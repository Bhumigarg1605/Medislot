import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { Spinner } from './ui';
import { dashboardPathForRole } from '../authStorage';

export default function ProtectedRoute({ roles }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <div className="grid min-h-[55vh] place-items-center"><Spinner label="Checking your session"/></div>;
  if (!user) return <Navigate to="/login" state={{ from: location }} replace/>;
  const userRole = String(user.role || '').trim().toUpperCase();
  if (roles && !roles.includes(userRole)) return <Navigate to={dashboardPathForRole(userRole) || '/login'} replace/>;
  return <Outlet/>;
}
