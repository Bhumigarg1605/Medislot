'use strict';
const nodemailer = require('nodemailer');

let transport;
function getTransport() {
  if (!process.env.SMTP_HOST || !process.env.SMTP_PORT || !process.env.SMTP_USER || !process.env.SMTP_PASS) {
    throw new Error('SMTP is not fully configured');
  }
  if (!transport) {
    transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT),
      secure: Number(process.env.SMTP_PORT) === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    });
  }
  return transport;
}

async function sendPasswordResetEmail({ to, fullName, resetUrl }) {
  const from = process.env.SMTP_FROM || process.env.SMTP_USER;
  const safeName = escapeHtml(fullName || 'there');
  const safeUrl = escapeHtml(resetUrl);
  await getTransport().sendMail({
    from: `MediSlot <${from}>`,
    to,
    subject: 'Reset your MediSlot password',
    text: `Hello ${fullName || 'there'},\n\nUse this one-time link to reset your MediSlot password. It expires in 15 minutes:\n${resetUrl}\n\nIf you did not request a reset, you can ignore this email.`,
    html: `<!doctype html><html><body style="margin:0;background:#f3f8f7;font-family:Arial,sans-serif;color:#15343b"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:32px 12px"><tr><td align="center"><table role="presentation" width="560" cellspacing="0" cellpadding="0" style="max-width:560px;background:#fff;border-radius:16px;padding:32px"><tr><td><h1 style="font-size:22px;margin:0 0 20px">Reset your password</h1><p>Hello ${safeName},</p><p>We received a request to reset your MediSlot password. This one-time link expires in 15 minutes.</p><p style="margin:28px 0"><a href="${safeUrl}" style="background:#0f766e;color:#fff;text-decoration:none;padding:13px 20px;border-radius:8px;display:inline-block">Choose a new password</a></p><p style="font-size:13px;color:#64748b">If you did not request this, you can safely ignore this email. Your password will not change.</p></td></tr></table></td></tr></table></body></html>`,
  });
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

async function sendDoctorWelcomeEmail({ to, fullName, doctorCode, loginUrl, resetUrl }) {
  const from = process.env.SMTP_FROM || process.env.SMTP_USER;
  const safeName = escapeHtml(fullName || 'Doctor');
  const safeCode = escapeHtml(doctorCode);
  const safeLoginUrl = escapeHtml(loginUrl);
  const safeResetUrl = escapeHtml(resetUrl);
  await getTransport().sendMail({
    from: `MediSlot <${from}>`,
    to,
    subject: 'Your MediSlot doctor account is ready',
    text: `Hello ${fullName},\n\nYour MediSlot doctor account has been created. Doctor ID: ${doctorCode}. Sign in at ${loginUrl}. Set your password now using this one-time link (expires in 15 minutes): ${resetUrl}`,
    html: `<!doctype html><html><body style="margin:0;background:#f3f8f7;font-family:Arial,sans-serif;color:#15343b"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:32px 12px"><tr><td align="center"><table role="presentation" width="560" cellspacing="0" cellpadding="0" style="max-width:560px;background:#fff;border-radius:16px;padding:32px"><tr><td><h1 style="font-size:22px;margin:0 0 20px">Your doctor account is ready</h1><p>Hello ${safeName},</p><p>Your MediSlot doctor profile has been created by an administrator.</p><p><strong>Your Doctor ID:</strong> ${safeCode}</p><p>Use this ID or your registered email address to sign in.</p><p style="margin:24px 0"><a href="${safeLoginUrl}" style="background:#0f766e;color:#fff;text-decoration:none;padding:13px 20px;border-radius:8px;display:inline-block">Open MediSlot sign in</a></p><p>Before signing in, set a password with this one-time link. It expires in 15 minutes.</p><p><a href="${safeResetUrl}" style="color:#0f766e">Set your password</a></p><p style="font-size:13px;color:#64748b">If you did not expect this account, contact the MediSlot administrator.</p></td></tr></table></td></tr></table></body></html>`,
  });
}

async function sendAppointmentStatusEmail({ kind, to, fullName, appointment, token }) {
  const copy = {
    confirmed: { subject: 'Your MediSlot appointment is confirmed', heading: 'Appointment confirmed', body: 'Your appointment has been confirmed.' },
    cancelled: { subject: 'Your MediSlot appointment was cancelled', heading: 'Appointment cancelled', body: 'Your appointment has been cancelled.' },
    rescheduled: { subject: 'Your MediSlot reschedule request was sent', heading: 'Reschedule request sent', body: 'Your requested new time is waiting for doctor confirmation.' },
  }[kind];
  if (!copy) throw new Error('Unsupported appointment email type');
  const from = process.env.SMTP_FROM || process.env.SMTP_USER;
  const safeName = escapeHtml(fullName || 'there');
  const appointmentDay = new Date(appointment.appointmentDate).toISOString().slice(0, 10);
  const safeDay = escapeHtml(appointmentDay);
  const safeTime = escapeHtml(appointment.slotStartTime);
  const tokenLine = token ? `<p><strong>Queue token:</strong> ${escapeHtml(token)}</p>` : '';
  const tokenText = token ? `\nQueue token: ${token}` : '';
  await getTransport().sendMail({
    from: `MediSlot <${from}>`,
    to,
    subject: copy.subject,
    text: `Hello ${fullName || 'there'},\n\n${copy.body}\nDate: ${appointmentDay}\nTime: ${appointment.slotStartTime}${tokenText}`,
    html: `<!doctype html><html><body style="margin:0;background:#f3f8f7;font-family:Arial,sans-serif;color:#15343b"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:32px 12px"><tr><td align="center"><table role="presentation" width="560" cellspacing="0" cellpadding="0" style="max-width:560px;background:#fff;border-radius:16px;padding:32px"><tr><td><h1 style="font-size:22px;margin:0 0 20px">${copy.heading}</h1><p>Hello ${safeName},</p><p>${copy.body}</p><p><strong>Date:</strong> ${safeDay}<br/><strong>Time:</strong> ${safeTime}</p>${tokenLine}<p style="font-size:13px;color:#64748b">You can review this appointment in your MediSlot account.</p></td></tr></table></td></tr></table></body></html>`,
  });
}

module.exports = { sendPasswordResetEmail, sendDoctorWelcomeEmail, sendAppointmentStatusEmail };
