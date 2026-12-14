import Image from "next/image";
import Link from "next/link";
import { AppShell, EmptyState, PageHeader } from "@/components/ui";
import { serverSupabase } from "@/lib/supabase-server";
import { madhousePublicJoiningEnabled } from "@/lib/madhouse-public-joining";
import styles from "./join-directory.module.css";

type OrganisationCard = {
  id: string;
  name: string;
  slug: string;
  branding?: { logoSrc?: string; logoDarkSrc?: string; logoLightSrc?: string };
};

type JoinLocation = { id: string; name: string };

function localLogo(organisation: OrganisationCard) {
  const candidate = organisation.branding?.logoDarkSrc ?? organisation.branding?.logoSrc ?? organisation.branding?.logoLightSrc;
  if (candidate?.startsWith("/") && !candidate.startsWith("//") && !candidate.split("/").includes("..")) return candidate;
  if (organisation.slug === "madhouse-gym") return "/club-branding/madhouse-club-wide.png";
  return undefined;
}

export default async function JoinPage() {
  const supabase = await serverSupabase();
  const [{ data }, { data: { user } }] = await Promise.all([
    supabase.rpc("club_list_joinable_organisations"),
    supabase.auth.getUser(),
  ]);
  const organisations = Array.isArray(data) ? data as OrganisationCard[] : [];
  const cards = await Promise.all(organisations.map(async organisation => {
    const { data: locations } = await supabase.rpc("club_list_join_locations", { p_organisation_id: organisation.id });
    const madhouse = organisation.slug === "madhouse-gym";
    return {
      organisation,
      locations: Array.isArray(locations) ? locations as JoinLocation[] : [],
      canJoin: !madhouse || madhousePublicJoiningEnabled(),
      logo: localLogo(organisation),
    };
  }));

  return <AppShell className={`module-page ${styles.page}`}>
    <PageHeader title="Choose your gym" description="Explore membership options or link an existing gym membership to your R12 account." />
    {cards.length ? <div className={styles.grid} aria-label="Available gyms">
      {cards.map(({ organisation, locations, canJoin, logo }) => <article className={styles.card} key={organisation.id}>
        <div className={styles.logoFrame}>
          {logo ? <Image className={styles.logo} src={logo} alt={`${organisation.name} logo`} width={320} height={100} unoptimized />
            : <span className={styles.initial} aria-hidden="true">{organisation.name.trim().slice(0, 1).toUpperCase()}</span>}
        </div>
        <div className={styles.cardHeading}>
          <h2>{organisation.name}</h2>
          <div className={styles.locations} aria-label={`Available locations for ${organisation.name}`}>
            {locations.length ? locations.map(location => <span key={location.id}>{location.name}</span>) : <span>Locations confirmed during joining</span>}
          </div>
        </div>
        <div className={styles.actions}>
          {canJoin ? <Link className={styles.joinAction} href={`/join/${encodeURIComponent(organisation.slug)}`}>
            View membership options <span aria-hidden="true">→</span>
          </Link> : <div className={styles.unavailable} role="status">
            <strong>Online joining is currently unavailable</strong>
            <span>Existing members can still link their membership to R12.</span>
          </div>}
          <Link className={styles.memberAction} href="/member-hub/link">
            I already have a membership <span aria-hidden="true">→</span>
          </Link>
        </div>
      </article>)}
    </div> : <div className={styles.empty}>
      <EmptyState title="No gyms are available to join yet">Ask your gym for its current R12 joining link.</EmptyState>
      <Link className={styles.memberAction} href="/member-hub/link">I already have a membership <span aria-hidden="true">→</span></Link>
    </div>}
    {!user ? <div className={styles.signIn}><span>Already have an R12 account?</span><Link href="/account?mode=signIn&next=%2Fjoin">Sign in to continue</Link></div> : null}
  </AppShell>;
}
