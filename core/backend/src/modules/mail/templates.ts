import type { MailContentByPurpose, MailPurpose } from "./contract";
import type { MailLinks } from "./links";

export interface RenderedMail {
  subject: string;
  text: string;
  html: string;
}

interface Body {
  subject: string;
  paragraphs: string[];
  action?: { label: string; url: string };
  footer: string;
}

const IGNORE_IF_NOT_YOU = "If you did not ask for this, ignore this mail: nothing changes.";
const CHANGE_PASSWORD_IF_NOT_YOU =
  "If this was not you, sign in and change your password, or contact your building's administrator.";

function formatDate(date: Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(date) + " UTC";
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

// Plain text first; the HTML part carries the same words and no images,
// styles from elsewhere or tracking: nothing loads when the mail is opened.
function render(body: Body): RenderedMail {
  const text = [
    ...body.paragraphs,
    ...(body.action ? [`${body.action.label}: ${body.action.url}`] : []),
    body.footer,
    "-- Agora",
  ].join("\n\n") + "\n";
  const html = [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8">',
    '<meta name="referrer" content="no-referrer">',
    `<title>${escapeHtml(body.subject)}</title></head><body>`,
    ...body.paragraphs.map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`),
    ...(body.action
      ? [`<p><a href="${escapeHtml(body.action.url)}" rel="noreferrer">${escapeHtml(body.action.label)}</a></p>`]
      : []),
    `<p>${escapeHtml(body.footer)}</p>`,
    "<p>-- Agora</p>",
    "</body></html>",
  ].join("\n") + "\n";
  return { subject: body.subject, text, html };
}

type Renderers = {
  [P in MailPurpose]: (content: MailContentByPurpose[P], links: MailLinks) => Body;
};

const renderers: Renderers = {
  "verify-email": ({ token, expiresAt }, links) => ({
    subject: "Confirm your email address",
    paragraphs: [
      "Confirm this email address to finish creating your Agora account.",
      `The link works once, until ${formatDate(expiresAt)}.`,
    ],
    action: { label: "Confirm my email address", url: links.verifyEmail(token) },
    footer: IGNORE_IF_NOT_YOU,
  }),
  "reset-password": ({ token, expiresAt }, links) => ({
    subject: "Reset your password",
    paragraphs: [
      "Someone asked to reset the password of the Agora account that uses this email address.",
      `The link works once, until ${formatDate(expiresAt)}. Resetting signs you out everywhere; your second factor stays as it is.`,
    ],
    action: { label: "Choose a new password", url: links.resetPassword(token) },
    footer: IGNORE_IF_NOT_YOU,
  }),
  "invite-existing-account": ({ token, expiresAt, organizationName }, links) => ({
    subject: "You are invited to a building on Agora",
    paragraphs: [
      `An administrator of ${organizationName} invited you to join it on Agora.`,
      `Sign in with this email address and accept the invitation before ${formatDate(expiresAt)}.`,
    ],
    action: { label: "Open the invitation", url: links.joinWithInvite(token) },
    footer: "If you do not expect this invitation, ignore this mail: you will not be added.",
  }),
  "invite-new-address": ({ token, expiresAt, organizationName }, links) => ({
    subject: "You are invited to a building on Agora",
    paragraphs: [
      `An administrator of ${organizationName} invited you to join it on Agora.`,
      `Create your account with exactly this email address before ${formatDate(expiresAt)}; the invitation is accepted when you do.`,
    ],
    action: { label: "Create my account", url: links.registerWithInvite(token) },
    footer: "If you do not expect this invitation, ignore this mail: no account is created.",
  }),
  "export-done": ({ exportedAt }, links) => ({
    subject: "Your data was exported",
    paragraphs: [
      `A copy of your Agora data was downloaded from your account on ${formatDate(exportedAt)}.`,
      "The file is not attached to this mail.",
    ],
    action: { label: "Open Agora", url: links.home() },
    footer: CHANGE_PASSWORD_IF_NOT_YOU,
  }),
  "account-erased": ({ erasedAt }) => ({
    subject: "Your Agora account was erased",
    paragraphs: [
      `Your Agora account was erased on ${formatDate(erasedAt)}: your email address, name and password are gone, your memberships are closed and you are signed out.`,
      "Registering with this address later creates a new account.",
    ],
    footer: "This is the last mail Agora sends to this address for that account.",
  }),
};

export function renderMail<P extends MailPurpose>(
  purpose: P,
  content: MailContentByPurpose[P],
  links: MailLinks,
): RenderedMail {
  return render(renderers[purpose](content, links));
}
