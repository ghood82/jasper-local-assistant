import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { confirmDialog, NotificationHost, notifySuccess } from '../../../components/Notifications';
import '../../../index.css';

function Fixture() {
  const [result, setResult] = useState('No action');
  const request = async () => {
    const approved = await confirmDialog({ title: 'Delete sample memory?', message: 'This fixture does not access Jasper data.', tone: 'danger' });
    setResult(approved ? 'Approved' : 'Cancelled');
  };
  return <>
    <main>
      <button onClick={request}>Delete sample</button>
      <button onClick={() => notifySuccess('Saved sample')}>Show toast</button>
      <output aria-label="Result">{result}</output>
    </main>
    <NotificationHost />
  </>;
}

createRoot(document.getElementById('root')!).render(<Fixture />);
