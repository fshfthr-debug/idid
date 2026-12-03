import React, { useState } from 'react';
import { createWorker } from 'tesseract.js';

function captureLocation() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      position => resolve({
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
        accuracy: position.coords.accuracy
      }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 5000, maximumAge: 0 }
    );
  });
}

function canvasBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('Could not encode the waybill evidence image.'))), 'image/jpeg', 0.9);
  });
}

export default function FraudWaybillScanner({ onHash }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);

  const scan = async (file) => {
    if (!file) return;
    if (!/^image\//i.test(file.type) || file.size > 20 * 1024 * 1024) {
      setError('Select an image no larger than 20 MB.');
      return;
    }

    setBusy(true); setError(''); setResult(null);
    if (onHash) onHash('');
    let worker;
    let imageUrl;
    try {
      const location = await captureLocation();
      const timestamp = new Date().toISOString();
      imageUrl = URL.createObjectURL(file);
      const image = new Image();
      image.src = imageUrl;
      await new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = () => reject(new Error('The image could not be decoded.'));
      });

      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Canvas is unavailable in this browser.');
      context.drawImage(image, 0, 0);
      const stamp = location
        ? `${timestamp} | ${location.latitude.toFixed(6)}, ${location.longitude.toFixed(6)} (±${Math.round(location.accuracy)}m)`
        : `${timestamp} | GPS unavailable`;
      const stripHeight = Math.max(34, Math.round(canvas.width * 0.045));
      context.fillStyle = 'rgba(0, 0, 0, 0.72)';
      context.fillRect(0, canvas.height - stripHeight, canvas.width, stripHeight);
      context.fillStyle = '#ffffff';
      context.font = `${Math.max(14, Math.round(stripHeight * 0.38))}px sans-serif`;
      context.textBaseline = 'middle';
      context.fillText(stamp, 12, canvas.height - stripHeight / 2, canvas.width - 24);

      const stamped = await canvasBlob(canvas);
      const bytes = await stamped.arrayBuffer();
      if (!crypto.subtle) throw new Error('SHA-256 requires a secure browser context (HTTPS).');
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      const sha256 = Array.from(new Uint8Array(digest)).map(byte => byte.toString(16).padStart(2, '0')).join('');

      worker = await createWorker('eng');
      const recognition = await worker.recognize(canvas);
      setResult({
        text: recognition.data.text.trim(),
        sha256,
        timestamp,
        location,
        previewUrl: URL.createObjectURL(stamped)
      });
      if (onHash) onHash(sha256);
    } catch (err) {
      setError(err.message || 'Waybill OCR could not be completed.');
    } finally {
      if (worker) await worker.terminate();
      if (imageUrl) URL.revokeObjectURL(imageUrl);
      setBusy(false);
    }
  };

  return (
    <section className="panel">
      <div className="panel-head">
        <div className="panel-head-copy">
          <h3>Waybill camera scanner</h3>
          <p>OCR runs in this browser. The photo is watermarked with capture time and available GPS, then hashed locally.</p>
        </div>
        <span className="panel-eyebrow">CLIENT-SIDE OCR</span>
      </div>
      <div className="panel-body">
        <label className="btn">
          {busy ? 'Reading waybill…' : 'Capture or select waybill'}
          <input
            type="file"
            accept="image/*"
            capture="environment"
            disabled={busy}
            onChange={(event) => { scan(event.target.files?.[0]); event.target.value = ''; }}
            style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }}
            aria-label="Capture or select a waybill photo"
          />
        </label>
        {error && <div className="section-note" role="alert" style={{ marginTop: 10, color: 'var(--danger)' }}>{error}</div>}
        {result && (
          <div className="screen-grid" style={{ marginTop: 12 }}>
            <div>
              <img src={result.previewUrl} alt="Waybill scan" style={{ maxWidth: '100%', borderRadius: 8 }} />
              <p className="helper">SHA-256: <code>{result.sha256}</code></p>
            </div>
            <div className="field">
              <label htmlFor="waybill-ocr-text">OCR text (verify against the original)</label>
              <textarea id="waybill-ocr-text" className="input" rows="8" readOnly value={result.text || 'No readable text found.'} />
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
