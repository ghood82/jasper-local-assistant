import React, { Suspense } from 'react';

const ProfessionalJasperEye = React.lazy(async () => {
  const module = await import('../ProfessionalJasperEye');
  return { default: module.ProfessionalJasperEye };
});

const SimplifiedPresence = ({ active, processing }: { active: boolean; processing: boolean }) => (
  <div className="relative grid h-full w-full place-items-center overflow-hidden" aria-hidden="true">
    <div className={`absolute h-44 w-44 rounded-full bg-cyan-300/10 blur-3xl ${active ? 'opacity-100' : 'opacity-45'}`} />
    <div className={`h-28 w-28 rounded-full border border-cyan-200/30 bg-[radial-gradient(circle_at_45%_40%,rgba(255,255,255,.85),rgba(45,212,168,.28)_18%,rgba(15,23,42,.1)_55%,transparent_72%)] shadow-[0_0_70px_rgba(45,212,168,.2)] ${processing ? 'animate-pulse' : ''}`} />
  </div>
);

export const JasperVoicePresence = React.memo(({
  active,
  processing,
  audioLevel,
}: {
  active: boolean;
  processing: boolean;
  audioLevel: number;
}) => {
  const [simplified, setSimplified] = React.useState(false);
  // Stable identity: this component re-renders on every audio frame, and an
  // inline arrow here would recreate the WebGL eye renderer each render.
  const handleUnavailable = React.useCallback(() => setSimplified(true), []);
  const fallback = <SimplifiedPresence active={active} processing={processing} />;

  return (
    <div className="relative h-[240px] w-full max-w-[520px] overflow-hidden sm:h-[300px]" role="img" aria-label={`Jasper is ${processing ? 'working' : active ? 'active' : 'ready'}`}>
      <div className="absolute inset-0 [mask-image:radial-gradient(ellipse_48%_62%_at_50%_50%,black_34%,transparent_78%)]">
        {simplified ? fallback : (
          <Suspense fallback={fallback}>
            <ProfessionalJasperEye
              audioLevel={audioLevel}
              active={active}
              isProcessing={processing}
              hasVisual={false}
              className="absolute inset-0 h-full w-full"
              onUnavailable={handleUnavailable}
            />
          </Suspense>
        )}
      </div>
      {simplified && <span className="sr-only">Using simplified visuals.</span>}
    </div>
  );
});

JasperVoicePresence.displayName = 'JasperVoicePresence';
