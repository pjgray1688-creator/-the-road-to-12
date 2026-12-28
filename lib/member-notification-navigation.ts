/** Route the notification inbox inside the installed TWA's current web scope. */
export function memberNotificationInboxHref(pathname: string) {
  return pathname.startsWith("/training") ? "/training/notifications" : "/member-hub/notifications";
}
