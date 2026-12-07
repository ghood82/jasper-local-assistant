import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { SemiHeadlessLayer } from '../../../components/SemiHeadlessLayer';
import { useSemiHeadlessMode } from '../../../hooks/useSemiHeadlessMode';
import { enqueueBoardCommand } from '../../../utils/barehands/boardBus';
import '../../../index.css';
function Fixture() {
  const { isSemiHeadless, toggleSemiHeadless } = useSemiHeadlessMode();
  const [mounted, setMounted] = useState(true);
  return <>
    <div style={{ position: 'fixed', zIndex: 200, top: 0 }}>
      <button onClick={toggleSemiHeadless}>Toggle evaluation</button>
      <button onClick={() => enqueueBoardCommand({ a: 'add_card', title: 'Queued fixture' })}>Queue fixture card</button>
      <button onClick={() => setMounted(false)}>Unmount overlay</button>
      <output aria-label="Evaluation active">{String(isSemiHeadless)}</output>
    </div>
    {mounted && <SemiHeadlessLayer audioLevel={0} active={false} isProcessing={false} hasVisual={false} activity="sleeping" />}
  </>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
