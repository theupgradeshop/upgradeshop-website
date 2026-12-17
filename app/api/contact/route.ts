import { NextResponse } from "next/server";
import { SESClient, SendEmailCommand } from "@aws-sdk/client-ses";
import { clientIp } from "@/lib/client-ip";

// Initialize AWS SES Client
const sesClient = new SESClient({
  region: process.env.AWS_SES_REGION || "us-east-1",
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID || "",
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || "",
  },
});

// Simple in-memory rate limiting (5 messages per IP per 10 minutes), as on the waitlist route
const RATE_LIMIT_WINDOW = 10 * 60 * 1000;
const RATE_LIMIT_MAX = 5;
const ipRequests = new Map<string, number[]>();

function isRateLimited(ip: string): boolean {
  const now = Date.now();
  const recent = (ipRequests.get(ip) || []).filter((t) => now - t < RATE_LIMIT_WINDOW);
  if (recent.length >= RATE_LIMIT_MAX) return true;
  recent.push(now);
  ipRequests.set(ip, recent);
  return false;
}

function text(value: unknown, maxLength: number): string {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export async function POST(request: Request) {
  try {
    if (isRateLimited(clientIp(request))) {
      return NextResponse.json(
        { error: "Too many requests. Please try again later." },
        { status: 429 }
      );
    }

    const body = await request.json();
    const name = text(body?.name, 120).replace(/\s+/g, " "); // one line: it goes into the subject
    const email = text(body?.email, 254);
    const phone = text(body?.phone, 40);
    const message = text(body?.message, 10000);

    // Validate required fields
    if (!name || !email || !message) {
      return NextResponse.json(
        { error: "Missing required fields" },
        { status: 400 }
      );
    }

    // Validate email format
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      return NextResponse.json(
        { error: "Invalid email format" },
        { status: 400 }
      );
    }

    // Send email via AWS SES
    const emailParams = {
      Source: process.env.SMTP_FROM || "noreply@example.com",
      Destination: {
        ToAddresses: [process.env.CONTACT_EMAIL || "contact@example.com"],
      },
      Message: {
        Subject: {
          Data: `New Contact Form Submission from ${name}`,
          Charset: "UTF-8",
        },
        Body: {
          Html: {
            Data: `
<!DOCTYPE html>
<html>
<head>
  <style>
    body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
    .container { max-width: 600px; margin: 0 auto; padding: 20px; }
    h2 { color: #0066cc; border-bottom: 2px solid #0066cc; padding-bottom: 10px; }
    .info-row { margin: 10px 0; padding: 10px; background: #f5f5f5; border-radius: 4px; }
    .label { font-weight: bold; color: #555; }
    .message-box { background: #fff; border-left: 4px solid #0066cc; padding: 15px; margin: 20px 0; }
  </style>
</head>
<body>
  <div class="container">
    <h2>New Contact Form Submission</h2>
    <div class="info-row">
      <span class="label">Name:</span> ${escapeHtml(name)}
    </div>
    <div class="info-row">
      <span class="label">Email:</span> <a href="mailto:${encodeURIComponent(email)}">${escapeHtml(email)}</a>
    </div>
    <div class="info-row">
      <span class="label">Phone:</span> ${escapeHtml(phone) || "Not provided"}
    </div>
    <div class="message-box">
      <h3>Message:</h3>
      <p>${escapeHtml(message).replace(/\n/g, "<br>")}</p>
    </div>
    <hr>
    <p style="color: #888; font-size: 12px;">
      Submitted on: ${new Date().toLocaleString()}
    </p>
  </div>
</body>
</html>
            `,
            Charset: "UTF-8",
          },
          Text: {
            Data: `
New Contact Form Submission

Name: ${name}
Email: ${email}
Phone: ${phone || "Not provided"}

Message:
${message}

---
Submitted on: ${new Date().toLocaleString()}
            `,
            Charset: "UTF-8",
          },
        },
      },
      ReplyToAddresses: [email],
    };

    const command = new SendEmailCommand(emailParams);
    await sesClient.send(command);

    console.log("Email sent successfully via AWS SES");

    return NextResponse.json(
      { success: true, message: "Message sent successfully" },
      { status: 200 }
    );
  } catch (error) {
    console.error("Error processing contact form:", error);
    return NextResponse.json(
      { error: "Failed to send message. Please try again later." },
      { status: 500 }
    );
  }
}
