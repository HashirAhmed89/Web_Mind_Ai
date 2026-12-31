import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import ProtectedRoute from './components/ProtectedRoute';
import AppLayout from './components/AppLayout';
import Landing from './pages/Landing';
import Login from './pages/Login';
import Register from './pages/Register';
import Dashboard from './pages/Dashboard';
import Websites from './pages/Websites';
import WebsiteDetails from './pages/WebsiteDetails';
import Chat from './pages/Chat';
import ChatHistory from './pages/ChatHistory';
import Profile from './pages/Profile';
import NotFound from './pages/NotFound';

const ProtectedPage = ({ children }) => (
  <ProtectedRoute>
    <AppLayout>{children}</AppLayout>
  </ProtectedRoute>
);

export const App = () => (
  <AuthProvider>
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/login" element={<Login />} />
        <Route path="/register" element={<Register />} />

        <Route path="/dashboard" element={<ProtectedPage><Dashboard /></ProtectedPage>} />
        <Route path="/websites" element={<ProtectedPage><Websites /></ProtectedPage>} />
        <Route path="/websites/:id" element={<ProtectedPage><WebsiteDetails /></ProtectedPage>} />
        <Route path="/chat" element={<ProtectedPage><Chat /></ProtectedPage>} />
        <Route path="/history" element={<ProtectedPage><ChatHistory /></ProtectedPage>} />
        <Route path="/profile" element={<ProtectedPage><Profile /></ProtectedPage>} />

        <Route path="*" element={<NotFound />} />
      </Routes>
    </BrowserRouter>
  </AuthProvider>
);

export default App;
