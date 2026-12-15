import express from "express";
import { supabase } from "../config/database.js";
import {
  authenticateUser,
  checkRoleExpiration,
  getUserInfo,
  requireMasterAdmin,
} from "../middleware/authMiddleware.js";

const router = express.Router();
const RECENT_ACTIVITY_LIMIT = 10;
const TREND_MONTHS = 24;

router.use(authenticateUser, getUserInfo(), checkRoleExpiration, requireMasterAdmin);

const sectionFailure = (section, error) => {
  console.error(`[Retention analytics] ${section} query failed:`, error);
  return {
    data: null,
    error: `Unable to load ${section}.`,
  };
};

async function readSection(section, query) {
  try {
    const data = await query();
    return { data, error: null };
  } catch (error) {
    return sectionFailure(section, error);
  }
}

async function fetchAllRows(buildQuery, pageSize = 1000) {
  const rows = [];
  let from = 0;

  while (true) {
    const { data, error } = await buildQuery().range(from, from + pageSize - 1);
    if (error) throw error;
    const page = data || [];
    rows.push(...page);
    if (page.length < pageSize) return rows;
    from += pageSize;
  }
}

function monthKey(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function toMonthLabel(key) {
  const [year, month] = key.split("-").map(Number);
  return new Intl.DateTimeFormat("en", { month: "short", year: "numeric", timeZone: "UTC" })
    .format(new Date(Date.UTC(year, month - 1, 1)));
}

function createAttendanceTrends(events) {
  const byMonth = new Map();

  for (const event of events) {
    const key = monthKey(event.attended_at);
    if (!key || !event.user_id || !event.event_id) continue;

    if (!byMonth.has(key)) byMonth.set(key, new Set());
    byMonth.get(key).add(`${event.user_id}:${event.event_id}`);
  }

  return [...byMonth.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, attendance]) => ({
      month: toMonthLabel(month),
      verifiedAttendances: attendance.size,
      distinctUsers: new Set([...attendance].map((value) => value.split(":")[0])).size,
    }));
}

function createLifecycle(totalUsers, summaries) {
  const stages = new Map([
    ["not_yet_activated", 0],
    ["activated", 0],
    ["repeat_attendee", 0],
  ]);
  const seenUsers = new Set();

  for (const summary of summaries) {
    if (!summary.user_id || seenUsers.has(summary.user_id)) continue;
    seenUsers.add(summary.user_id);
    if (stages.has(summary.lifecycle_stage)) {
      stages.set(summary.lifecycle_stage, stages.get(summary.lifecycle_stage) + 1);
    }
  }

  // The view may only expose users with attendance. The users table is the source
  // of truth for the population, so all remaining users are not yet activated.
  const activatedOnly = stages.get("activated") || 0;
  const repeatAttendees = stages.get("repeat_attendee") || 0;
  const activatedUsers = activatedOnly + repeatAttendees;
  const notYetActivated = Math.max(totalUsers - activatedUsers, 0);

  const values = [
    { stage: "not_yet_activated", label: "Not Yet Activated", count: notYetActivated },
    { stage: "activated", label: "Activated", count: activatedOnly },
    { stage: "repeat_attendee", label: "Repeat Attendee", count: repeatAttendees },
  ];

  return {
    lifecycle: values.map((item) => ({
      ...item,
      percentage: totalUsers > 0 ? Number(((item.count / totalUsers) * 100).toFixed(1)) : null,
    })),
    activatedUsers,
    repeatAttendees,
  };
}

function createCampaignPerformance(campaigns, enrollments) {
  const counts = new Map();
  for (const enrollment of enrollments) {
    if (!enrollment.campaign_id) continue;
    const current = counts.get(enrollment.campaign_id) || { enrolled: 0, converted: 0, eligible: 0 };
    current.enrolled += 1;
    const status = String(enrollment.enrollment_status || "").toLowerCase();
    if (status === "converted") current.converted += 1;
    if (!['exited', 'suppressed', 'cancelled'].includes(status)) current.eligible += 1;
    counts.set(enrollment.campaign_id, current);
  }

  return campaigns.map((campaign) => {
    const metrics = counts.get(campaign.id) || { enrolled: 0, converted: 0, eligible: 0 };
    return {
      campaignName: campaign.campaign_name,
      campaignCode: campaign.campaign_code,
      status: campaign.campaign_status,
      enrolledUsers: metrics.enrolled,
      convertedUsers: metrics.converted,
      eligibleEnrollments: metrics.eligible,
      conversionRate: metrics.eligible > 0
        ? Number(((metrics.converted / metrics.eligible) * 100).toFixed(1))
        : null,
      conversionWindowDays: campaign.conversion_window_days,
    };
  });
}

function createMessageAnalytics(logs) {
  const statuses = ["pending", "sent", "delivered", "failed", "cancelled"];
  const channels = ["email", "in_app", "web_push"];
  const totals = Object.fromEntries(statuses.map((status) => [status, 0]));
  const channelBreakdown = Object.fromEntries(channels.map((channel) => [
    channel,
    { channel, ...Object.fromEntries(statuses.map((status) => [status, 0])), total: 0 },
  ]));

  for (const log of logs) {
    const status = String(log.delivery_status || "pending").toLowerCase();
    const channel = String(log.channel || "").toLowerCase();
    if (status in totals) totals[status] += 1;
    if (channel in channelBreakdown) {
      channelBreakdown[channel].total += 1;
      if (status in totals) channelBreakdown[channel][status] += 1;
    }
  }

  return {
    totalScheduled: logs.filter((log) => Boolean(log.scheduled_at)).length,
    ...totals,
    channels: Object.values(channelBreakdown),
  };
}

function createRecentActivity(attendance, enrollments, messages) {
  return [
    ...attendance.map((item) => ({
      timestamp: item.attended_at || item.created_at,
      type: "attendance",
      description: "Verified attendance recorded",
    })),
    ...enrollments.map((item) => ({
      timestamp: item.converted_at || item.enrolled_at || item.created_at,
      type: item.enrollment_status === "converted" ? "conversion" : "enrollment",
      description: item.enrollment_status === "converted" ? "Campaign enrollment converted" : "Campaign enrollment created",
    })),
    ...messages.map((item) => ({
      timestamp: item.sent_at || item.scheduled_at || item.created_at,
      type: "message",
      description: `Message recorded as ${item.delivery_status || "pending"}`,
    })),
  ]
    .filter((item) => item.timestamp)
    .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
    .slice(0, RECENT_ACTIVITY_LIMIT);
}

router.get("/overview", async (_req, res) => {
  const trendStart = new Date();
  trendStart.setUTCMonth(trendStart.getUTCMonth() - (TREND_MONTHS - 1), 1);
  trendStart.setUTCHours(0, 0, 0, 0);

  const [users, lifecycle, attendance, campaigns, enrollments, messages, recentAttendance, recentEnrollments, recentMessages] = await Promise.all([
    readSection("total users", async () => {
      const { count, error } = await supabase.from("users").select("id", { count: "exact", head: true });
      if (error) throw error;
      return count || 0;
    }),
    readSection("user lifecycle", async () => {
      const { data, error } = await supabase
        .from("retention_user_summary")
        .select("user_id,lifecycle_stage,total_verified_attendances");
      if (error) throw error;
      return data || [];
    }),
    readSection("attendance trends", async () => {
      const { data, error } = await supabase
        .from("retention_events")
        .select("user_id,event_id,attended_at")
        .eq("is_valid", true)
        .gte("attended_at", trendStart.toISOString())
        .order("attended_at", { ascending: true });
      if (error) throw error;
      return data || [];
    }),
    readSection("campaign performance", async () => {
      const { data, error } = await supabase
        .from("retention_campaigns")
        .select("id,campaign_code,campaign_name,campaign_status,conversion_window_days")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data || [];
    }),
    readSection("campaign enrollments", async () => {
      return fetchAllRows(() => supabase
        .from("retention_enrollments")
        .select("id,campaign_id,enrollment_status")
        .order("id", { ascending: true }));
    }),
    readSection("communication delivery", async () => {
      return fetchAllRows(() => supabase
        .from("retention_message_logs")
        .select("id,channel,delivery_status,scheduled_at")
        .order("id", { ascending: true }));
    }),
    readSection("recent attendance activity", async () => {
      const { data, error } = await supabase.from("retention_events")
        .select("attended_at,created_at").eq("is_valid", true)
        .order("attended_at", { ascending: false }).limit(RECENT_ACTIVITY_LIMIT);
      if (error) throw error;
      return data || [];
    }),
    readSection("recent enrollment activity", async () => {
      const { data, error } = await supabase.from("retention_enrollments")
        .select("enrollment_status,enrolled_at,converted_at,created_at")
        .order("created_at", { ascending: false }).limit(RECENT_ACTIVITY_LIMIT);
      if (error) throw error;
      return data || [];
    }),
    readSection("recent message activity", async () => {
      const { data, error } = await supabase.from("retention_message_logs")
        .select("delivery_status,scheduled_at,sent_at,created_at")
        .order("created_at", { ascending: false }).limit(RECENT_ACTIVITY_LIMIT);
      if (error) throw error;
      return data || [];
    }),
  ]);

  const errors = {};
  for (const [key, result] of Object.entries({ users, lifecycle, attendance, campaigns, enrollments, messages, recentAttendance, recentEnrollments, recentMessages })) {
    if (result.error) errors[key] = result.error;
  }

  const lifecycleData = users.data !== null && lifecycle.data !== null
    ? createLifecycle(users.data, lifecycle.data)
    : null;
  const campaignPerformance = campaigns.data !== null && enrollments.data !== null
    ? createCampaignPerformance(campaigns.data, enrollments.data)
    : null;

  return res.status(200).json({
    success: true,
    data: {
      overview: lifecycleData ? {
        totalUsers: users.data,
        activatedUsers: lifecycleData.activatedUsers,
        repeatAttendees: lifecycleData.repeatAttendees,
        activationRate: users.data > 0 ? Number(((lifecycleData.activatedUsers / users.data) * 100).toFixed(1)) : null,
        repeatAttendanceRate: lifecycleData.activatedUsers > 0
          ? Number(((lifecycleData.repeatAttendees / lifecycleData.activatedUsers) * 100).toFixed(1))
          : null,
        activeCampaigns: campaigns.data === null ? null : campaigns.data.filter((item) => item.campaign_status === "active").length,
        totalCampaignEnrollments: enrollments.data === null ? null : enrollments.data.length,
        convertedEnrollments: enrollments.data === null ? null : enrollments.data.filter((item) => item.enrollment_status === "converted").length,
      } : null,
      lifecycle: lifecycleData?.lifecycle || null,
      attendanceTrends: attendance.data === null ? null : createAttendanceTrends(attendance.data),
      campaignPerformance,
      messageAnalytics: messages.data === null ? null : createMessageAnalytics(messages.data),
      campaignStatus: campaigns.data === null ? null : ["draft", "active", "paused", "archived"].map((status) => ({
        status,
        count: campaigns.data.filter((campaign) => campaign.campaign_status === status).length,
      })),
      recentActivity: recentAttendance.data !== null && recentEnrollments.data !== null && recentMessages.data !== null
        ? createRecentActivity(recentAttendance.data, recentEnrollments.data, recentMessages.data)
        : null,
      metadata: {
        generatedAt: new Date().toISOString(),
        attendanceTrendMonths: TREND_MONTHS,
        sectionErrors: errors,
      },
    },
  });
});

export default router;
