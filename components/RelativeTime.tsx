"use client";

import TimeAgo from "react-timeago";

export default function RelativeTime({ ts }: { ts: number }) {
  const ms = ts > 0 && ts < 1e12 ? ts * 1000 : ts;
  return <TimeAgo date={ms} />;
}
