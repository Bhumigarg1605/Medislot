'use strict';

const prisma = require('./prisma');
const { publishNotification } = require('./queueEvents');

let timer;
let running = false;
const timeFormatter = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

async function sendDueReminders() {
  if (running) return;
  running = true;
  try {
    const now = new Date();
    const candidates = await prisma.appointment.findMany({
      where: { status: 'CONFIRMED', reminder30MinSent: false, confirmedAt: { gt: now, lte: new Date(now.getTime() + 30 * 60 * 1000) } },
      select: { id: true, patientId: true, doctorId: true, confirmedAt: true, venueOrRoom: true, doctor: { select: { fullName: true } } },
    });
    for (const appointment of candidates) {
      const notification = await prisma.$transaction(async (tx) => {
        const claimed = await tx.appointment.updateMany({ where: { id: appointment.id, status: 'CONFIRMED', reminder30MinSent: false }, data: { reminder30MinSent: true } });
        if (!claimed.count) return null;
        const confirmedTime = timeFormatter.format(appointment.confirmedAt);
        const message = `Reminder: Half an hour (30 minutes) is left for your appointment with Dr. ${appointment.doctor.fullName} at ${confirmedTime} (${appointment.venueOrRoom || 'venue details in your appointment'}). Please make sure you are not late!`;
        return tx.notification.create({ data: { userId: appointment.patientId, role: 'PATIENT', title: 'Appointment reminder', message } });
      });
      if (notification) publishNotification(appointment.patientId, 'PATIENT', notification);
    }
  } catch (error) {
    console.error('Appointment reminder scan failed:', error.message);
  } finally {
    running = false;
  }
}

function startAppointmentReminders() {
  if (timer) return;
  void sendDueReminders();
  timer = setInterval(sendDueReminders, 30_000);
  timer.unref?.();
}
function stopAppointmentReminders() { if (timer) clearInterval(timer); timer = undefined; }

module.exports = { startAppointmentReminders, stopAppointmentReminders, sendDueReminders };
