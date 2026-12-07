import React from 'react';
import { createRoot } from 'react-dom/client';
import { OffboardingPanel } from '../../../components/OffboardingPanel';
import { NotificationHost } from '../../../components/Notifications';
import '../../../index.css';
createRoot(document.getElementById('root')!).render(<><OffboardingPanel /><NotificationHost /></>);
