"use client";

import { useEffect, useState } from "react";

export function MemberLinkedNotice() {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(false), 6000);
    return () => window.clearTimeout(timer);
  }, []);
  if (!visible) return null;
  return <p className="member-linked-notice" role="status">Your existing Madhouse membership is linked. Welcome to your Member Area.</p>;
}
