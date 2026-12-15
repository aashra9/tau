import { lazy, Suspense, useEffect, useState } from 'react';
import { SCENE_DISPLAY_MIME } from '../lib/document';
import type { Display } from '../types';
import { LatexPreview } from './Previews';

// Three.js is heavy and only needed when a notebook contains 3D output.
const Scene3d = lazy(() => import('./Scene3d').then((module) => ({ default: module.Scene3d })));

/**
 * Build a data URL for SVG output. An `<img>` never executes scripts embedded
 * in an SVG, unlike an inline or iframe document. Binary payloads arrive
 * base64-encoded; a raw XML string is URI-encoded instead.
 */
function svgDataUrl(data: string): string {
  if (data.trimStart().startsWith('<')) {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(data)}`;
  }
  return `data:image/svg+xml;base64,${data}`;
}

/**
 * Rich HTML output (for example an interactive Sage 3D scene) runs in a
 * sandboxed iframe. A blob URL is used instead of `srcDoc` so the document
 * does not inherit the app's CSP, while the sandbox keeps it from touching
 * the app or its Tauri APIs.
 */
function HtmlDisplay({ html }: { html: string }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const blobUrl = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    setUrl(blobUrl);
    return () => URL.revokeObjectURL(blobUrl);
  }, [html]);
  if (!url) return null;
  return (
    <iframe className="output-html" title="Interactive output" sandbox="allow-scripts" src={url} />
  );
}

/**
 * Rich displays for one cell: images, interactive 3D scenes, sandboxed HTML,
 * and typeset math. Saved HTML output stays hidden until the notebook is
 * trusted, because it runs scripts.
 */
export function CellDisplays({ displays, trusted }: { displays: Display[]; trusted: boolean }) {
  return (
    <>
      {displays.map((display, displayIndex) =>
        display.mime === 'image/png' ? (
          <img
            key={`display-${displayIndex}`}
            className="output-image"
            alt="Cell output"
            src={`data:image/png;base64,${display.data}`}
          />
        ) : display.mime === 'image/svg+xml' ? (
          <img
            key={`display-${displayIndex}`}
            className="output-image"
            alt="Cell output"
            src={svgDataUrl(display.data)}
          />
        ) : display.mime === SCENE_DISPLAY_MIME ? (
          <Suspense
            key={`display-${displayIndex}`}
            fallback={<div className="output-scene" role="status" aria-label="Loading 3D output" />}
          >
            <Scene3d data={display.data} />
          </Suspense>
        ) : display.mime === 'text/html' ? (
          trusted ? (
            <HtmlDisplay key={`display-${displayIndex}`} html={display.data} />
          ) : (
            <div key={`display-${displayIndex}`} className="output-html-blocked" role="note">
              Saved HTML output is hidden until you trust this notebook.
            </div>
          )
        ) : display.mime === 'text/latex' ? (
          <div key={`display-${displayIndex}`} className="output-latex">
            <LatexPreview source={`\\[${display.data}\\]`} />
          </div>
        ) : null,
      )}
    </>
  );
}
