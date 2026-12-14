import { AuthCallbackClient } from "@/components/auth-callback-client";
import { authDestination } from "@/lib/auth-return";

export default async function AuthCallbackPage({ searchParams }: { searchParams: Promise<{ app?: string; next?: string; oauth?: string; error?: string; error_description?: string }> }) {
  const params = await searchParams;
  const context = authDestination(await searchParams, true);
  return <AuthCallbackClient app={context.app} next={context.next} oauth={params.oauth === "1"} providerError={params.error ? "Sign-in was not completed. You can try again or continue with email." : undefined} />;
}
