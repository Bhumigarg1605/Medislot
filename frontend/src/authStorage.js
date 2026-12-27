export const AUTH_TOKEN_KEY = 'medislot_token';

export function dashboardPathForRole(role) {
  const normalizedRole = String(role || '').trim().toUpperCase();
  const paths = {
    ADMIN: '/admin/dashboard',
    DOCTOR: '/doctor/dashboard',
    PATIENT: '/patient/dashboard',
  };
  return paths[normalizedRole] || null;
}
