// Links in mails are built only from the configured public origin, never from a
// request's Host or Origin header. Pages of the frontend that open them:
// - /verify-email and /reset-password read the token from the fragment (after
//   `#`), which browsers never send to a server, and use it only after the
//   person presses a button (#218). These two pages are not built yet.
// - /join and /register also take the invite in the fragment
//   (`#invite=`). The claim form of /join reads it, removes the fragment and
//   waits for the button (claim-invite-form.tsx). The register form does not
//   read it yet.
export const mailLinkPaths = {
  verifyEmail: "/verify-email",
  resetPassword: "/reset-password",
  joinWithInvite: "/join",
  registerWithInvite: "/register",
} as const;

export interface MailLinks {
  verifyEmail(token: string): string;
  resetPassword(token: string): string;
  joinWithInvite(token: string): string;
  registerWithInvite(token: string): string;
  home(): string;
}

export function createMailLinks(publicOrigin: string): MailLinks {
  const origin = new URL(publicOrigin).origin;
  const withFragment = (path: string, key: string, token: string) =>
    `${origin}${path}#${key}=${encodeURIComponent(token)}`;

  return {
    verifyEmail: (token) => withFragment(mailLinkPaths.verifyEmail, "token", token),
    resetPassword: (token) => withFragment(mailLinkPaths.resetPassword, "token", token),
    joinWithInvite: (token) => withFragment(mailLinkPaths.joinWithInvite, "invite", token),
    registerWithInvite: (token) => withFragment(mailLinkPaths.registerWithInvite, "invite", token),
    home: () => `${origin}/`,
  };
}
