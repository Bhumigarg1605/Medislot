import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import Navbar from './components/Navbar';
import ProtectedRoute from './components/ProtectedRoute';
import AppErrorBoundary from './components/AppErrorBoundary';
import ChatDrawer from './components/ChatDrawer';
import AuthPages from './pages/AuthPages';
import { Landing, PatientHome, PatientDashboard, BookingPage, HospitalDetails, MyAppointments, AppointmentDetails } from './pages/PatientPages';
import DoctorDashboard from './pages/DoctorDashboard';
import { AdminDashboard, AdminHospitals, AdminDoctors, AdminAppointments } from './pages/AdminPages';

function AppLayout() {
  const location = useLocation();
  return <AuthProvider><div className="min-h-screen bg-mist text-ink"><Navbar/><AppErrorBoundary key={location.pathname}><Routes>
    <Route path="/" element={<Landing/>}/>
    <Route path="/login" element={<AuthPages mode="login"/>}/>
    <Route path="/register" element={<AuthPages mode="register"/>}/>
    <Route path="/forgot-password" element={<AuthPages mode="forgot"/>}/>
    <Route path="/reset-password" element={<AuthPages mode="reset"/>}/>
    <Route element={<ProtectedRoute roles={['PATIENT']}/> }>
      <Route path="/patient" element={<PatientHome/>}/>
      <Route path="/patient/dashboard" element={<PatientDashboard/>}/>
      <Route path="/book/:doctorId/:hospitalId" element={<BookingPage/>}/>
      <Route path="/hospitals/:id" element={<HospitalDetails/>}/>
      <Route path="/patient/appointments" element={<MyAppointments/>}/>
      <Route path="/patient/appointments/:id" element={<AppointmentDetails/>}/>
    </Route>
    <Route element={<ProtectedRoute roles={['DOCTOR']}/> }><Route path="/doctor" element={<DoctorDashboard/>}/><Route path="/doctor/dashboard" element={<DoctorDashboard/>}/></Route>
    <Route element={<ProtectedRoute roles={['ADMIN']}/> }>
      <Route path="/admin" element={<AdminDashboard/>}/>
      <Route path="/admin/dashboard" element={<AdminDashboard/>}/>
      <Route path="/admin/hospitals" element={<AdminHospitals/>}/>
      <Route path="/admin/doctors" element={<AdminDoctors/>}/>
      <Route path="/admin/appointments" element={<AdminAppointments/>}/>
    </Route>
    <Route path="*" element={<Navigate to="/" replace/>}/>
  </Routes></AppErrorBoundary><ChatDrawer/></div></AuthProvider>;
}
export default function App() { return <AppLayout/>; }
