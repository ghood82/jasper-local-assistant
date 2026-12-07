import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { OpenAIModelFallbackNotice } from '../../../components/OpenAIModelFallbackNotice';
import type { OpenAIModelFallbackInfo } from '../../../services/liveVoiceTypes';

function Fixture() {
  const [notice, setNotice] = useState<OpenAIModelFallbackInfo | null>(null);
  const [shell, setShell] = useState('dashboard');
  return <main className="min-h-screen bg-slate-950 p-4 pt-60 text-white">
    <h1>{shell === 'orb' ? 'Orb fixture' : 'Dashboard fixture'}</h1>
    <button onClick={() => setShell(shell === 'orb' ? 'dashboard' : 'orb')}>Change shell</button>
    {['active', 'wake', 'call assist'].map(mode => <button key={mode} className="m-2 block border p-2" onClick={() => setNotice({ requestedModel: 'gpt-realtime-2.1', actualModel: 'gpt-realtime-2-fixture' })}>Simulate {mode} fallback</button>)}
    <OpenAIModelFallbackNotice fallback={notice} onDismiss={() => setNotice(null)} />
  </main>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
