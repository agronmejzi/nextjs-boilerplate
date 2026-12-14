import type { SVGProps } from "react";

/** One consistent outline icon set (24px grid, 1.7 stroke), drawn after the approved reference. */
const P = {
  grid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  sunrise: "M12 3v4M5.6 7.6l1.4 1.4M18.4 7.6 17 9M3 15h18M7 15a5 5 0 0 1 10 0M5 19h14",
  chart: "M3 3v18h18M7 16l5-6 3 3 6-8",
  spark: "M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8zM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z",
  cap: "M2 9l10-5 10 5-10 5zM6 11v5q6 5 12 0v-5M22 9v7",
  funnel: "M3 4h18l-7 8v6l-4 2v-8z",
  users: "M3 21v-2q0-5 6-5t6 5v2M9 3a4 4 0 1 0 .01 0M16 4a4 4 0 0 1 0 7.5M17 14q4 .5 4 5v2",
  lifebuoy: "M12 3a9 9 0 1 0 .01 0M12 8a4 4 0 1 0 .01 0M5.6 5.6l3.6 3.6M14.8 14.8l3.6 3.6M18.4 5.6l-3.6 3.6M9.2 14.8l-3.6 3.6",
  award: "M12 2a6 6 0 1 0 .01 0M8.5 13 7 22l5-3 5 3-1.5-9",
  briefcase: "M3 7h18v13H3zM8 7V4h8v3M3 12h18",
  calendar: "M3 5h18v16H3zM7 3v4m10-4v4M3 10h18",
  wand: "M4 20 16 8M14 4v2M19 9h2M18 4l-1.4 1.4M20 14l-1.4-1.4M14 6l4 4",
  rules: "M9 6h12M9 12h12M9 18h12M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2",
  book: "M4 4h6a3 3 0 0 1 3 3v14a2 2 0 0 0-2-2H4zM20 4h-5a3 3 0 0 0-2 1M20 4v15h-7",
  pin: "M12 22s7-6.5 7-12a7 7 0 0 0-14 0c0 5.5 7 12 7 12zM12 7.5a2.5 2.5 0 1 0 .01 0",
  clock: "M12 3a9 9 0 1 0 .01 0M12 7v5l3 2",
  id: "M3 5h18v14H3zM8 9.5a2 2 0 1 0 .01 0M5.5 16q.5-3 2.5-3t2.5 3M14 10h4M14 14h3",
  user: "M4 21v-1q0-6 8-6t8 6v1M12 3a5 5 0 1 0 .01 0",
  plane: "M3 13l7-2 4-7h2l-1 7 5 1 1 2-6 1-2 6h-2l-1-6-6-1z",
  swap: "M4 8h14l-4-4M20 16H6l4 4",
  check: "M4 12l5 5L20 6",
  alert: "M12 3 2 20h20zM12 10v4M12 17v.5",
  wallet: "M3 6h17v15H3zM3 6l14-4v4M21 12h-6v4h6z",
  coins: "M9 4c4 0 7 1.3 7 3s-3 3-7 3-7-1.3-7-3 3-3 7-3zM2 7v5c0 1.7 3 3 7 3M16 11c3.9 0 6 1.3 6 3s-3 3-7 3-7-1.3-7-3M8 14v4c0 1.7 3 3 7 3s7-1.3 7-3v-4",
  euro: "M17 6.5A7 7 0 1 0 17 17.5M4 10h9M4 14h9",
  pie: "M12 3v9h9A9 9 0 1 1 12 3zM15 2.5A9 9 0 0 1 21.5 9H15z",
  box: "M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10",
  tasks: "M9 6h11M9 12h11M9 18h11M4 5h2v2H4zM4 11h2v2H4zM4 17h2v2H4z",
  star: "M12 3l2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 16.8 6.6 19.7l1.1-6.1L3.2 9.4l6.1-.8z",
  chat: "M3 3h18v14H9l-6 4zM8 8h8m-8 4h5",
  bus: "M5 3h14v14H5zM5 11h14M8 21v-4M16 21v-4M8 14h.01M16 14h.01",
  bell: "M4 18h16l-2-4V9a6 6 0 0 0-12 0v5zM10 21h4",
  megaphone: "M3 10v4h4l8 5V5L7 10zM18 9a4 4 0 0 1 0 6",
  inbox: "M3 13l3-9h12l3 9v7H3zM3 13h5l1 3h6l1-3h5",
  globe: "M12 3a9 9 0 1 0 .01 0M3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18",
  building: "M4 21V5l8-3 8 3v16M4 21h16M9 9h.01M15 9h.01M9 13h.01M15 13h.01M10 21v-4h4v4",
  key: "M15 3a6 6 0 1 1-5.5 8.4L3 18v3h3v-2h2v-2h2l1.6-1.6A6 6 0 0 1 15 3zM16.5 7.5h.01",
  receipt: "M5 3h14v18l-3-2-2 2-2-2-2 2-2-2-3 2zM9 8h6M9 12h6",
  shield: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM9 12l2 2 4-4",
  console: "M3 4h18v16H3zM7 9l3 3-3 3M13 15h4",
  child: "M12 3a3 3 0 1 0 .01 0M7 21l2-8h6l2 8M7 11l5 2 5-2",
  menu: "M4 6h16M4 12h16M4 18h16",
  close: "M6 6l12 12M18 6 6 18",
  chevronDown: "M6 9l6 6 6-6",
  chevronRight: "M9 6l6 6-6 6",
  collapse: "M15 6l-6 6 6 6M20 4v16",
  expand: "M9 6l6 6-6 6M4 4v16",
  logout: "M15 4h5v16h-5M10 8l-4 4 4 4M6 12h10",
  arrowRight: "M5 12h14M13 6l6 6-6 6",
  filter: "M4 5h16M7 12h10M10 19h4",
  upload: "M12 16V4M7 9l5-5 5 5M4 20h16",
  plus: "M12 5v14M5 12h14",
  info: "M12 3a9 9 0 1 0 .01 0M12 11v6M12 7.5v.5",
  search: "M11 4a7 7 0 1 0 .01 0M20 20l-3.8-3.8",
  trendUp: "M3 17l6-6 4 4 8-8M15 7h6v6",
  trendDown: "M3 7l6 6 4-4 8 8M15 17h6v-6",
} as const;

export type IconName = keyof typeof P;

export function Icon({ name, size = 19, ...props }: { name: IconName; size?: number } & Omit<SVGProps<SVGSVGElement>, "name">) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={1.7}
      strokeLinejoin="round" strokeLinecap="round" aria-hidden="true" focusable="false" {...props}
      style={{ flex: "none", ...props.style }}>
      <path d={P[name]} />
    </svg>
  );
}

/** Institution mark used when a school has not uploaded its own logo. */
export function BrandMark({ size = 34 }: { size?: number }) {
  return (
    <svg viewBox="0 0 40 40" width={size} height={size} aria-hidden="true" focusable="false" style={{ flex: "none" }}>
      <path fill="#427cff" d="M1 12L20 2l19 10-19 10zM1 19l19 10 19-10v7L20 37 1 26z" />
    </svg>
  );
}
