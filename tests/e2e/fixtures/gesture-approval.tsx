import React, { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { GestureControlPanel } from '../../../components/GestureControlPanel';
import '../../../index.css';
function Fixture() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [attempts, setAttempts] = useState(0);
  const [commands, setCommands] = useState(0);
  return <><output aria-label="Camera attempts">{attempts}</output><output aria-label="Gesture commands">{commands}</output><video ref={videoRef} />
    <GestureControlPanel videoRef={videoRef} isVisionActive={false} placement="inline"
      onEnsureCameraActive={async () => { setAttempts(value => value + 1); return false; }}
      onResolveCameraVideoElement={async () => videoRef.current} onStopCamera={() => {}} onLog={() => {}} onGestureCommand={() => setCommands(value => value + 1)} />
  </>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
