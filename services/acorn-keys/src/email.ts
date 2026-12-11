import acornIcon from "../assets/acorn-icon.png";

const RESEND_API_URL = "https://api.resend.com/emails";

const PAGE = "#F3EBDD";
const CARD = "#FBF9F3";
const INK = "#191410";
const MUTED = "#5B5348";
const WASH = "#EAE3D7";
const LINE = "#D1C8BD";
const BUTTON = "#2B2017";
const BUTTON_INK = "#F8F2E8";

const SERIF = `"Fraunces", "Iowan Old Style", Palatino, Georgia, serif`;
const SANS = `"Source Sans 3", "Source Sans Pro", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
const MONO = `"SF Mono", ui-monospace, Menlo, Consolas, monospace`;

export type EmailMessage = {
  to: string;
  subject: string;
  text: string;
  html: string;
};

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function shareInviteEmail(
  to: string,
  formattedCode: string,
  downloadUrl: string,
): EmailMessage {
  const code = escapeHtml(formattedCode);
  const url = escapeHtml(downloadUrl);
  return {
    to,
    subject: "You’re invited to Acorn",
    text: `Someone invited you to try Acorn for meeting notes.\n\n1. Download Acorn: ${downloadUrl}\n2. Open Settings → Pro\n3. Enter this share code:\n\n${formattedCode}\n\n4. Confirm a work email (not Gmail or Outlook) for 30 days of Pro.\n\nIf this email is delayed, the same code still works when you paste it in the app.\n\nIf you didn’t expect this, ignore the email.\n`,
    html: brandedEmail(
      "Someone invited you to Acorn — local meeting notes. Your share code is inside.",
      "You’re invited",
      `
            <p style="margin:0 0 20px;color:${INK};font-family:${SANS};font-size:16px;line-height:1.5;">
              Someone invited you to try Acorn for meeting notes.
            </p>
            <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 28px;">
              <tr>
                <td style="background:${BUTTON};border-radius:999px;">
                  <a href="${url}" style="display:inline-block;padding:11px 22px;color:${BUTTON_INK};font-family:${SANS};font-size:14px;font-weight:600;line-height:1;text-decoration:none;">
                    Download Acorn
                  </a>
                </td>
              </tr>
            </table>
            <p style="margin:0 0 8px;color:${MUTED};font-family:${SANS};font-size:12px;letter-spacing:0.02em;">
              Your share code
            </p>
            ${codeBlock(code)}
            <p style="margin:20px 0 0;color:${MUTED};font-family:${SANS};font-size:14px;line-height:1.55;">
              After you install, open <strong style="color:${INK};font-weight:600;">Settings → Pro</strong>,
              paste this code, and confirm a work email — not Gmail or Outlook — for 30 days of Pro.
              If this email is delayed, the same code still works when you paste it in the app.
            </p>
            `,
    ),
  };
}

export function shareVerifyEmail(to: string, otp: string): EmailMessage {
  const code = escapeHtml(otp);
  return {
    to,
    subject: "Your Acorn confirmation code",
    text: `Your Acorn confirmation code is ${otp}.\n\nEnter it in Settings → Pro to prove this work email is yours. It expires in 15 minutes.\n\nIf you didn’t ask for this, ignore the email.\n`,
    html: brandedEmail(
      "Your Acorn confirmation code",
      "Confirm this email",
      `
            <p style="margin:0 0 20px;color:${INK};font-family:${SANS};font-size:16px;line-height:1.5;">
              Enter this code in Settings → Pro to prove this work inbox is yours.
            </p>
            ${codeBlock(code)}
            <p style="margin:20px 0 0;color:${MUTED};font-family:${SANS};font-size:14px;line-height:1.55;">
              It expires in 15 minutes. If you didn’t ask for this, ignore the email.
            </p>
            `,
    ),
  };
}

function iconBase64(): string {
  let binary = "";
  for (const byte of new Uint8Array(acornIcon)) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

export async function sendEmail(
  env: Env,
  message: EmailMessage,
): Promise<boolean> {
  try {
    const response = await fetch(RESEND_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: env.RESEND_FROM,
        to: [message.to],
        subject: message.subject,
        text: message.text,
        html: message.html,
        attachments: [
          {
            filename: "acorn.png",
            content: iconBase64(),
            content_id: "acorn-icon",
            content_type: "image/png",
            content_disposition: "inline",
          },
        ],
      }),
    });
    if (!response.ok) {
      console.error(
        JSON.stringify({ message: "resend_failed", status: response.status }),
      );
    }
    return response.ok;
  } catch (error) {
    console.error(
      JSON.stringify({ message: "resend_unreachable", error: String(error) }),
    );
    return false;
  }
}

function brandedEmail(preheader: string, title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <title>Acorn</title>
  <link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,500&family=Source+Sans+3:wght@400;600&display=swap" rel="stylesheet">
</head>
<body style="margin:0;padding:0;background:${PAGE};">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${preheader}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${PAGE};">
    <tr>
      <td align="center" style="padding:36px 16px;">
        <table role="presentation" width="480" cellpadding="0" cellspacing="0" style="width:100%;max-width:480px;background:${CARD};border:1px solid ${LINE};border-radius:16px;">
          <tr>
            <td style="padding:28px 28px 8px;">
              <table role="presentation" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="vertical-align:middle;padding-right:14px;">
                    <img src="cid:acorn-icon" width="56" height="56" alt="Acorn" style="display:block;width:56px;height:56px;border:0;">
                  </td>
                  <td style="vertical-align:middle;">
                    <p style="margin:0;color:${INK};font-family:${SERIF};font-size:28px;font-weight:500;line-height:1;letter-spacing:-0.02em;">
                      Acorn
                    </p>
                    <p style="margin:6px 0 0;color:${MUTED};font-family:${SANS};font-size:14px;line-height:1.3;">
                      Local meeting notes. Live Ask.
                    </p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:20px 28px 32px;">
              <h1 style="margin:0 0 12px;color:${INK};font-family:${SANS};font-size:20px;font-weight:600;line-height:1.25;">
                ${title}
              </h1>
              ${body}
            </td>
          </tr>
        </table>
        <p style="margin:18px 0 0;color:${MUTED};font-family:${SANS};font-size:12px;line-height:1.45;">
          If you didn’t expect this, you can ignore the email.
        </p>
      </td>
    </tr>
  </table>
</body>
</html>
`;
}

function codeBlock(code: string): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${WASH};border-radius:12px;">
          <tr>
            <td align="center" style="padding:16px 12px;color:${INK};font-family:${MONO};font-size:18px;letter-spacing:0.08em;line-height:1.4;">
              ${code}
            </td>
          </tr>
        </table>`;
}
