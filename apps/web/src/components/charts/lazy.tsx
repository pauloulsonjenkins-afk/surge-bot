"use client";

import dynamic from "next/dynamic";
import { Skeleton } from "@/components/ui/Skeleton";

/**
 * The charts, loaded after the page rather than with it. The chart library (Recharts) is about 400 KB of the 1 MB a
 * chart page used to download and parse before a phone could show or tap anything (1 Dec 2026). Pages import charts
 * from here, never from the chart files themselves, so the figures and tables come first and the charts follow. Each
 * placeholder is about the chart's own height, so nothing jumps when it arrives.
 */
const placeholder = (height: string) =>
  function ChartPlaceholder() {
    return <Skeleton className={`${height} w-full`} />;
  };

export const WinLossLines = dynamic(() => import("@/components/admin/WinLossLines").then((m) => m.WinLossLines), { ssr: false, loading: placeholder("h-56") });
export const DailyPnlChart = dynamic(() => import("@/components/admin/DailyPnlChart").then((m) => m.DailyPnlChart), { ssr: false, loading: placeholder("h-64") });

export const DailyResultsChart = dynamic(() => import("@/components/dashboard/DailyResultsChart").then((m) => m.DailyResultsChart), { ssr: false, loading: placeholder("h-64") });
export const HitRateTrendChart = dynamic(() => import("@/components/dashboard/HitRateTrendChart").then((m) => m.HitRateTrendChart), { ssr: false, loading: placeholder("h-60") });
export const RateBarChart = dynamic(() => import("@/components/dashboard/RateBarChart").then((m) => m.RateBarChart), { ssr: false, loading: placeholder("h-48") });

export const RunningProfitChart = dynamic(() => import("@/components/horses/HorseCharts").then((m) => m.RunningProfitChart), { ssr: false, loading: placeholder("h-56") });
export const CourseChart = dynamic(() => import("@/components/horses/HorseCharts").then((m) => m.CourseChart), { ssr: false, loading: placeholder("h-40") });
export const PeriodProfitChart = dynamic(() => import("@/components/horses/HorseCharts").then((m) => m.PeriodProfitChart), { ssr: false, loading: placeholder("h-48") });
export const ByChoiceChart = dynamic(() => import("@/components/horses/HorseCharts").then((m) => m.ByChoiceChart), { ssr: false, loading: placeholder("h-64") });
