"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { ArrowLeft, BarChart3, RefreshCw, ShieldAlert } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import supabase from "@/lib/supabaseClient";

const API_URL = (process.env.NEXT_PUBLIC_API_URL || "").replace(/\/api\/?$/, "");
const LIFECYCLE_COLORS = ["#94a3b8", "#154CB3", "#10B981"];
const STATUS_COLORS: Record<string, string> = {
  draft: "bg-slate-100 text-slate-700",
  active: "bg-emerald-100 text-emerald-700",
  paused: "bg-amber-100 text-amber-700",
  archived: "bg-slate-200 text-slate-600",
};

type Overview = {
  totalUsers: number;
  activatedUsers: number;
  repeatAttendees: number;
  activationRate: number | null;
  repeatAttendanceRate: number | null;
  activeCampaigns: number | null;
  totalCampaignEnrollments: number | null;
  convertedEnrollments: number | null;
};

type RetentionData = {
  overview: Overview | null;
  lifecycle: Array<{ stage: string; label: string; count: number; percentage: number | null }> | null;
  attendanceTrends: Array<{ month: string; verifiedAttendances: number; distinctUsers: number }> | null;
  campaignPerformance: Array<{
    campaignName: string;
    campaignCode: string;
    status: string;
    enrolledUsers: number;
    convertedUsers: number;
    eligibleEnrollments: number;
    conversionRate: number | null;
    conversionWindowDays: number | null;
  }> | null;
  messageAnalytics: {
    totalScheduled: number;
    pending: number;
    sent: number;
    delivered: number;
    failed: number;
    cancelled: number;
    channels: Array<{ channel: string; total: number; pending: number; sent: number; delivered: number; failed: number; cancelled: number }>;
  } | null;
  campaignStatus: Array<{ status: string; count: number }> | null;
  recentActivity: Array<{ timestamp: string; type: string; description: string }> | null;
  metadata: { generatedAt: string; attendanceTrendMonths: number; sectionErrors: Record<string, string> };
};

type ApiResponse = { success: boolean; data: RetentionData };

function formatPercent(value: number | null) {
  return value === null ? "—" : `${value.toFixed(1)}%`;
}

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Unavailable" : date.toLocaleString();
}

function MetricCard({ label, value, detail }: { label: string; value: string | number; detail: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-2 text-2xl font-bold text-slate-900">{value}</p>
      <p className="mt-1 text-xs text-slate-500">{detail}</p>
    </div>
  );
}

function EmptyState({ text }: { text: string }) {
  return <div className="flex h-64 items-center justify-center text-center text-sm text-slate-500">{text}</div>;
}

function SectionError({ message }: { message?: string }) {
  if (!message) return null;
  return <p role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{message}</p>;
}

function sectionError(data: RetentionData, keys: string[]) {
  return keys.map((key) => data.metadata.sectionErrors[key]).find(Boolean);
}

export default function RetentionAnalyticsPage() {
  const { session, isLoading: authLoading, isMasterAdmin } = useAuth();
  const router = useRouter();
  const [dashboard, setDashboard] = useState<RetentionData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadDashboard = useCallback(async (manual = false) => {
    if (!session?.access_token) return;
    manual ? setRefreshing(true) : setLoading(true);
    setError(null);
    try {
      const { data: fresh } = await supabase.auth.getSession();
      const token = fresh.session?.access_token || session.access_token;
      const response = await fetch(`${API_URL}/api/retention/overview`, {
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        cache: "no-store",
      });
      const payload = await response.json().catch(() => null) as ApiResponse | { error?: string } | null;
      if (!response.ok || !payload || !("success" in payload) || !payload.success) {
        throw new Error((payload && "error" in payload && payload.error) || `Unable to load retention analytics (${response.status}).`);
      }
      setDashboard(payload.data);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Unable to load retention analytics.");
      setDashboard(null);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [session?.access_token]);

  useEffect(() => {
    if (!authLoading && !isMasterAdmin) router.replace("/error?error=not_authorized");
  }, [authLoading, isMasterAdmin, router]);

  useEffect(() => {
    if (!authLoading && isMasterAdmin && session?.access_token) void loadDashboard();
  }, [authLoading, isMasterAdmin, loadDashboard, session?.access_token]);

  if (authLoading || (loading && !dashboard)) {
    return <div className="flex min-h-[60vh] items-center justify-center"><div className="h-10 w-10 animate-spin rounded-full border-4 border-[#154CB3] border-t-transparent" aria-label="Loading retention analytics" /></div>;
  }

  if (!isMasterAdmin) return null;

  if (error || !dashboard) {
    return (
      <main className="mx-auto max-w-4xl p-6 sm:p-8">
        <Link href="/masteradmin" className="inline-flex items-center gap-2 text-sm font-semibold text-[#154CB3] hover:underline"><ArrowLeft className="h-4 w-4" /> Back to Master Admin</Link>
        <div role="alert" className="mt-6 rounded-xl border border-red-200 bg-red-50 p-6 text-red-800">
          <ShieldAlert className="mb-3 h-7 w-7" />
          <h1 className="text-lg font-bold">Retention analytics could not be loaded</h1>
          <p className="mt-1 text-sm">{error || "The dashboard returned no data."}</p>
          <button onClick={() => void loadDashboard(true)} className="mt-4 rounded-lg bg-[#154CB3] px-4 py-2 text-sm font-semibold text-white">Try again</button>
        </div>
      </main>
    );
  }

  const { overview, lifecycle, attendanceTrends, campaignPerformance, messageAnalytics, campaignStatus, recentActivity, metadata } = dashboard;
  const lifecycleError = sectionError(dashboard, ["users", "lifecycle"]);
  const campaignError = sectionError(dashboard, ["campaigns", "enrollments"]);

  return (
    <main className="min-h-screen bg-slate-50 p-4 sm:p-6 lg:p-8">
      <div className="mx-auto max-w-7xl space-y-6">
        <header className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
          <div className="flex flex-col justify-between gap-4 md:flex-row md:items-start">
            <div>
              <Link href="/masteradmin" className="inline-flex items-center gap-2 text-sm font-semibold text-[#154CB3] hover:underline"><ArrowLeft className="h-4 w-4" /> Back to Master Admin</Link>
              <h1 className="mt-4 text-2xl font-bold text-slate-900 sm:text-3xl">Retention Analytics</h1>
              <p className="mt-1 text-sm text-slate-600">Monitor user activation, repeat attendance, campaign performance, and communication delivery.</p>
            </div>
            <div className="flex flex-col items-start gap-2 text-sm text-slate-500 md:items-end">
              <span className="rounded-full bg-amber-100 px-3 py-1 font-semibold text-amber-800">Staging data</span>
              <span>Last refreshed: {formatDate(metadata.generatedAt)}</span>
              <button onClick={() => void loadDashboard(true)} disabled={refreshing} className="inline-flex items-center gap-2 rounded-lg border border-[#154CB3] px-3 py-2 font-semibold text-[#154CB3] hover:bg-blue-50 disabled:opacity-60">
                <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} /> Refresh
              </button>
            </div>
          </div>
        </header>

        <section aria-label="Key performance indicators">
          <SectionError message={lifecycleError || campaignError} />
          {overview ? <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <MetricCard label="Total Users" value={overview.totalUsers} detail="Users table population" />
            <MetricCard label="Activated Users" value={overview.activatedUsers} detail="At least one verified attendance" />
            <MetricCard label="Repeat Attendees" value={overview.repeatAttendees} detail="At least two distinct events" />
            <MetricCard label="Activation Rate" value={formatPercent(overview.activationRate)} detail="Activated / total users" />
            <MetricCard label="Repeat Attendance Rate" value={formatPercent(overview.repeatAttendanceRate)} detail="Repeat / activated users" />
            <MetricCard label="Active Campaigns" value={overview.activeCampaigns ?? "—"} detail="Campaign status: active" />
            <MetricCard label="Campaign Enrollments" value={overview.totalCampaignEnrollments ?? "—"} detail="All enrollment statuses" />
            <MetricCard label="Converted Enrollments" value={overview.convertedEnrollments ?? "—"} detail="Enrollment status: converted" />
          </div> : <EmptyState text="Overview data is unavailable because one or more required queries failed." />}
        </section>

        <div className="grid gap-6 lg:grid-cols-2">
          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="text-lg font-bold text-slate-900">User Lifecycle Distribution</h2>
            <p className="mt-1 text-sm text-slate-500">Lifecycle stage by user population.</p>
            <SectionError message={lifecycleError} />
            {lifecycle ? lifecycle.some((item) => item.count > 0) ? <div className="mt-4 h-72"><ResponsiveContainer width="100%" height="100%"><PieChart><Pie data={lifecycle} dataKey="count" nameKey="label" innerRadius={58} outerRadius={92} paddingAngle={2}>{lifecycle.map((item, index) => <Cell key={item.stage} fill={LIFECYCLE_COLORS[index]} />)}</Pie><Tooltip /><Legend /></PieChart></ResponsiveContainer></div> : <EmptyState text="No user lifecycle data is available yet." /> : <EmptyState text="Lifecycle data could not be loaded." />}
            {lifecycle && <div className="mt-2 grid grid-cols-3 gap-2 text-center text-xs text-slate-600">{lifecycle.map((item) => <div key={item.stage}><span className="block font-bold text-slate-900">{item.count}</span>{item.label}: {formatPercent(item.percentage)}</div>)}</div>}
          </section>

          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="text-lg font-bold text-slate-900">Campaign Status Overview</h2>
            <p className="mt-1 text-sm text-slate-500">Current campaign configuration only. This dashboard is read-only.</p>
            <SectionError message={sectionError(dashboard, ["campaigns"])} />
            {campaignStatus ? campaignStatus.some((item) => item.count > 0) ? <div className="mt-5 space-y-3">{campaignStatus.map((item) => <div key={item.status} className="flex items-center justify-between rounded-lg border border-slate-100 px-4 py-3"><span className={`rounded-full px-2.5 py-1 text-xs font-bold capitalize ${STATUS_COLORS[item.status]}`}>{item.status}</span><span className="text-lg font-bold text-slate-900">{item.count}</span></div>)}</div> : <EmptyState text="No campaigns have been configured." /> : <EmptyState text="Campaign status data could not be loaded." />}
          </section>
        </div>

        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-lg font-bold text-slate-900">Attendance Trends</h2>
          <p className="mt-1 text-sm text-slate-500">Valid, de-duplicated user-event attendance for the last {metadata.attendanceTrendMonths} months.</p>
          <SectionError message={sectionError(dashboard, ["attendance"])} />
          {attendanceTrends ? attendanceTrends.length ? <div className="mt-4 h-80"><ResponsiveContainer width="100%" height="100%"><LineChart data={attendanceTrends}><CartesianGrid strokeDasharray="3 3" /><XAxis dataKey="month" tick={{ fontSize: 12 }} /><YAxis allowDecimals={false} /><Tooltip /><Legend /><Line type="monotone" dataKey="verifiedAttendances" name="Verified attendances" stroke="#154CB3" strokeWidth={2} /><Line type="monotone" dataKey="distinctUsers" name="Distinct users" stroke="#10B981" strokeWidth={2} /></LineChart></ResponsiveContainer></div> : <EmptyState text="No valid attendance records were found in this period." /> : <EmptyState text="Attendance trend data could not be loaded." />}
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-lg font-bold text-slate-900">Campaign Performance</h2>
          <p className="mt-1 text-sm text-slate-500">Conversion is based on recorded enrollment status, not message delivery.</p>
          <SectionError message={campaignError} />
          {campaignPerformance ? campaignPerformance.length ? <div className="mt-4 overflow-x-auto"><table className="w-full min-w-[800px] text-left text-sm"><thead className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500"><tr><th className="pb-3 pr-4">Campaign</th><th className="pb-3 pr-4">Code</th><th className="pb-3 pr-4">Status</th><th className="pb-3 pr-4">Enrolled</th><th className="pb-3 pr-4">Converted</th><th className="pb-3 pr-4">Conversion Rate</th><th className="pb-3">Window</th></tr></thead><tbody>{campaignPerformance.map((campaign) => <tr key={campaign.campaignCode} className="border-b border-slate-100 last:border-0"><td className="py-3 pr-4 font-semibold text-slate-800">{campaign.campaignName}</td><td className="py-3 pr-4 font-mono text-xs text-slate-600">{campaign.campaignCode}</td><td className="py-3 pr-4"><span className={`rounded-full px-2 py-1 text-xs font-bold capitalize ${STATUS_COLORS[campaign.status] || STATUS_COLORS.draft}`}>{campaign.status}</span></td><td className="py-3 pr-4">{campaign.enrolledUsers}</td><td className="py-3 pr-4">{campaign.convertedUsers}</td><td className="py-3 pr-4">{formatPercent(campaign.conversionRate)}</td><td className="py-3">{campaign.conversionWindowDays ?? "—"}{campaign.conversionWindowDays !== null ? " days" : ""}</td></tr>)}</tbody></table></div> : <EmptyState text="No campaign configurations were found." /> : <EmptyState text="Campaign performance could not be loaded." />}
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-lg font-bold text-slate-900">Communication Delivery Analytics</h2>
          <p className="mt-1 text-sm text-slate-500">This reflects database scheduling and recorded delivery statuses only; scheduled messages are not evidence of sending or delivery.</p>
          <SectionError message={sectionError(dashboard, ["messages"])} />
          {messageAnalytics ? <><div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">{[["Scheduled", messageAnalytics.totalScheduled], ["Pending", messageAnalytics.pending], ["Sent", messageAnalytics.sent], ["Delivered", messageAnalytics.delivered], ["Failed", messageAnalytics.failed], ["Cancelled", messageAnalytics.cancelled]].map(([label, value]) => <div key={String(label)} className="rounded-lg bg-slate-50 p-3"><p className="text-xs font-semibold text-slate-500">{label}</p><p className="mt-1 text-xl font-bold text-slate-900">{value}</p></div>)}</div>{messageAnalytics.channels.some((channel) => channel.total > 0) ? <div className="mt-5 h-72"><ResponsiveContainer width="100%" height="100%"><BarChart data={messageAnalytics.channels}><CartesianGrid strokeDasharray="3 3" /><XAxis dataKey="channel" /><YAxis allowDecimals={false} /><Tooltip /><Legend /><Bar dataKey="pending" fill="#f59e0b" /><Bar dataKey="sent" fill="#154CB3" /><Bar dataKey="delivered" fill="#10B981" /><Bar dataKey="failed" fill="#ef4444" /><Bar dataKey="cancelled" fill="#94a3b8" /></BarChart></ResponsiveContainer></div> : <EmptyState text="No communication message logs were found." />}</> : <EmptyState text="Communication analytics could not be loaded." />}
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center gap-2"><BarChart3 className="h-5 w-5 text-[#154CB3]" /><h2 className="text-lg font-bold text-slate-900">Recent Retention Activity</h2></div>
          <SectionError message={sectionError(dashboard, ["recentAttendance", "recentEnrollments", "recentMessages"])} />
          {recentActivity ? recentActivity.length ? <ol className="mt-4 divide-y divide-slate-100">{recentActivity.map((activity, index) => <li key={`${activity.timestamp}-${index}`} className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:justify-between"><span className="font-medium text-slate-800">{activity.description}</span><time className="text-sm text-slate-500">{formatDate(activity.timestamp)}</time></li>)}</ol> : <EmptyState text="No recent retention activity is available." /> : <EmptyState text="Recent activity could not be loaded." />}
        </section>
      </div>
    </main>
  );
}
