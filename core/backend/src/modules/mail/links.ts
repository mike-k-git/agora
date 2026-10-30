// Links in mails are built only from the configured public origin, never from a
// request's Host or Origin header. Pages of the frontend that open them:
// - /verify-email and /reset-password read the token from the fragment (after
//   `#`), which browsers never send to a server, and use it only after the
//   person presses a button (#218). These two pages are not built yet.
// - /join and /register take an invite in `?invite=`, as /join already does
//   (claim-invite-form.tsx); /register does not read it yet.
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
  const withFragment = (path: string, token: string) =>
    `${origin}${path}#token=${encodeURIComponent(token)}`;
  const withInvite = (path: string, token: string) =>
    `${origin}${path}?invite=${encodeURIComponent(token)}`;

  return {
    verifyEmail: (token) => withFragment(mailLinkPaths.verifyEmail, token),
    resetPassword: (token) => withFragment(mailLinkPaths.resetPassword, token),
    joinWithInvite: (token) => withInvite(mailLinkPaths.joinWithInvite, token),
    registerWithInvite: (token) => withInvite(mailLinkPaths.registerWithInvite, token),
    home: () => `${origin}/`,
  };
}
