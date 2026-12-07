import React, { useState } from 'react';
import { normalizeVisionImages, VISION_IMAGE_MAX_BYTES } from '../utils/visionFallback.js';

export type UploadedVisionImage = { imageBase64: string; mimeType: string };
type ImageAnswer = { text: string; provider: string };

export function ImageAnalysisPanel({ onAnalyze, providerNotice }: {
  onAnalyze: (image: UploadedVisionImage, question: string) => Promise<ImageAnswer>;
  providerNotice: string;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [question, setQuestion] = useState('Describe this image.');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<ImageAnswer | null>(null);
  const [error, setError] = useState('');

  const analyze = async () => {
    if (!file || busy) return;
    setBusy(true);
    setAnswer(null);
    setError('');
    try {
      if (file.size > VISION_IMAGE_MAX_BYTES) throw new Error('The selected image is too large to analyse (the limit is 8 MB).');
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('The selected image could not be read.'));
        reader.readAsDataURL(file);
      });
      const checked = normalizeVisionImages([{ imageBase64: dataUrl }]);
      if (!checked.ok) throw new Error(checked.message);
      setAnswer(await onAnalyze(checked.images![0], question || 'Describe this image.'));
    } catch (failure: any) {
      setError(`Image analysis unavailable: ${failure?.message || 'the request failed.'}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Analyze an image" className="mt-5 space-y-4 rounded-xl border border-slate-200 bg-white p-5 text-slate-800">
      <h2 className="text-lg font-semibold">Analyze an image</h2>
      <p className="text-sm text-slate-600">{providerNotice} Selecting a file does not send it or open the camera.</p>
      <label className="block text-sm font-medium">
        Image file
        <input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} className="mt-1 block w-full" onChange={event => {
          setFile(event.target.files?.[0] || null);
          setAnswer(null);
          setError('');
        }} />
      </label>
      <label className="block text-sm font-medium">
        Question about the image (optional)
        <textarea value={question} placeholder="Leave empty to describe the image." disabled={busy} onChange={event => setQuestion(event.target.value)} className="mt-1 block w-full rounded border border-slate-300 p-2" />
      </label>
      <button type="button" disabled={!file || busy} onClick={() => void analyze()} className="rounded bg-blue-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
        {busy ? 'Analyzing image…' : 'Analyze selected image'}
      </button>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {answer && <div role="status" className="space-y-2 text-sm"><p className="font-semibold">Answered by {answer.provider}</p><p className="whitespace-pre-wrap">{answer.text}</p></div>}
    </section>
  );
}
