"use client";
import { useEffect, useState } from "react";
import styles from "./madhouse-seasonal-greeting.module.css";
type Season = "christmas" | "new-year" | null;
function seasonNow(): Season {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", year: "numeric", month: "numeric", day: "numeric" }).formatToParts(new Date()).map(part => [part.type, part.value]));
  const year = Number(parts.year), month = Number(parts.month), day = Number(parts.day);
  if (year === 2026 && month === 12) return "christmas";
  if (year === 2027 && month === 1 && day === 1) return "new-year";
  return null;
}
export function MadhouseSeasonalGreeting() {
  const [season, setSeason] = useState<Season>(() => seasonNow());
  useEffect(() => { const update = () => setSeason(seasonNow()); update(); const timer = window.setInterval(update, 30_000); return () => window.clearInterval(timer); }, []);
  if (!season) return null;
  const christmas = season === "christmas";
  return <aside className={`${styles.greeting} ${christmas ? styles.christmas : styles.newYear}`} aria-label={christmas ? "Season’s Greetings" : "New Year greeting"}>
    <span className={styles.snow} aria-hidden="true"/><span className={styles.holly} aria-hidden="true">✦</span>
    <div className={styles.message}><span>{christmas ? "MADHOUSE GYM · SEASON’S GREETINGS" : "MADHOUSE GYM · 2027"}</span><strong>{christmas ? "Season’s Greetings" : "Happy New Year!"}</strong><small>{christmas ? "From everyone at Madhouse Gym, thank you for being part of our community." : "Here’s to a stronger, healthier 2027."}</small></div>
    {christmas ? <svg className={styles.snowman} viewBox="0 0 112 100" role="img" aria-label="Snowman deadlifting a barbell"><g className={styles.lifter}><circle cx="55" cy="30" r="10" fill="#f4f4ee"/><path d="M47 27q8-12 16 0" fill="#ad2938"/><circle cx="52" cy="30" r="1" fill="#16191d"/><circle cx="58" cy="30" r="1" fill="#16191d"/><path d="m57 33 8 2-8 2" fill="#e87a3a"/><path d="M54 41c-13 6-13 19-8 25 8 8 18 2 20-6l-2-13Z" fill="#f4f4ee"/><path d="m50 48-12 12m24-11 12 8M50 64l-7 13m20-13 9 12" fill="none" stroke="#f4f4ee" strokeWidth="5" strokeLinecap="round"/><path d="M31 75h52M36 72v7m6-7v7m38-7v7m6-7v7" stroke="#aeb4bd" strokeWidth="3" strokeLinecap="round"/></g></svg> : <span className={styles.spark} aria-hidden="true">✧</span>}
    {christmas ? <span className={styles.sleigh} aria-hidden="true">🦌 · 🦌　🛷</span> : null}
  </aside>;
}
