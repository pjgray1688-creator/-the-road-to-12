"use client";
import Image from "next/image";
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
    {christmas ? <Image className={styles.artwork} src="/seasonal/madhouse-festive-banner.png" alt="Season’s Greetings from Madhouse Gym. A moonlit Santa sleigh and reindeer pass above a snowman in a black Madhouse hat and purple scarf, holding a barbell loaded with red competition plates." fill sizes="(max-width: 620px) 100vw, 620px" priority/> : null}
    <span className={styles.snow} aria-hidden="true"/>
    {!christmas ? <div className={styles.message}><strong>Happy New Year!</strong><small>Here’s to a stronger, healthier 2027.</small></div> : null}
  </aside>;
}
