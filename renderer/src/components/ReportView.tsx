import { useEffect, useMemo, useState } from "react";
import type { ReportData, SegmentRecord } from "@shared/types";

interface ReportViewProps {
  report: ReportData | null;
}

const formatTs = (ts: number): string => {
  return new Date(ts).toLocaleTimeString();
};

const durationLabel = (segment: SegmentRecord): string => {
  const duration = Math.max(0, Math.round((segment.endTs - segment.startTs) / 1000));
  return `${duration}s`;
};

export const ReportView = ({ report }: ReportViewProps) => {
  const [resolvedImages, setResolvedImages] = useState<Record<string, string>>({});

  const requestedPaths = useMemo(() => {
    if (!report) {
      return [] as string[];
    }

    const paths = new Set<string>();
    for (const context of report.topStuckContexts) {
      if (context.screenshotPathOptional) {
        paths.add(context.screenshotPathOptional);
      }
    }
    for (const item of report.capturedImages) {
      paths.add(item.imagePath);
    }

    return [...paths];
  }, [report]);

  useEffect(() => {
    let cancelled = false;

    const loadImages = async () => {
      if (requestedPaths.length === 0) {
        setResolvedImages({});
        return;
      }

      const entries = await Promise.all(
        requestedPaths.map(async (filePath) => {
          const src = await window.studyApi.resolveLocalImage(filePath);
          return [filePath, src] as const;
        })
      );

      if (cancelled) {
        return;
      }

      const next: Record<string, string> = {};
      for (const [filePath, src] of entries) {
        if (src) {
          next[filePath] = src;
        }
      }
      setResolvedImages(next);
    };

    void loadImages();
    return () => {
      cancelled = true;
    };
  }, [requestedPaths]);

  if (!report) {
    return (
      <section className="panel">
        <h3>After-session report</h3>
        <p>No completed session report yet.</p>
      </section>
    );
  }

  return (
    <section className="panel report-grid">
      <h3>After-session report</h3>
      <p>
        Session #{report.sessionId} · {new Date(report.startedAt).toLocaleString()} to{" "}
        {new Date(report.endedAt).toLocaleString()}
      </p>

      <div className="report-columns">
        <article>
          <h4>Timeline Segments</h4>
          <ul className="timeline-list">
            {report.distractedSegments.map((segment) => (
              <li key={`d-${segment.id ?? segment.startTs}`}>
                DISTRACTED · {formatTs(segment.startTs)} - {formatTs(segment.endTs)} (
                {durationLabel(segment)})
              </li>
            ))}
            {report.stuckSegments.map((segment) => (
              <li key={`s-${segment.id ?? segment.startTs}`}>
                STUCK · {formatTs(segment.startTs)} - {formatTs(segment.endTs)} (
                {durationLabel(segment)})
              </li>
            ))}
          </ul>
        </article>

        <article>
          <h4>Top 5 Stuck Contexts</h4>
          <ul className="context-list">
            {report.topStuckContexts.map((context) => (
              <li key={context.eventId}>
                <p>
                  <strong>{formatTs(context.ts)}</strong>
                </p>
                <p>{context.contextText || "No OCR text captured"}</p>
                {context.screenshotPathOptional ? (
                  resolvedImages[context.screenshotPathOptional] ? (
                    <img
                      className="thumbnail"
                      src={resolvedImages[context.screenshotPathOptional]}
                      alt="stuck context screenshot"
                    />
                  ) : (
                    <p className="small-note">Image unavailable</p>
                  )
                ) : null}
              </li>
            ))}
          </ul>

          <h4>Captured Images</h4>
          <ul className="context-list">
            {report.capturedImages.length === 0 ? (
              <li>
                <p>No captured images in this session.</p>
              </li>
            ) : (
              report.capturedImages.map((item) => (
                <li key={`${item.eventId}-${item.imagePath}`}>
                  <p>
                    <strong>{formatTs(item.ts)}</strong> ·{" "}
                    {item.source === "webcam_distracted"
                      ? "Webcam distracted snapshot"
                      : "Trigger screenshot"}
                  </p>
                  {resolvedImages[item.imagePath] ? (
                    <img
                      className="thumbnail"
                      src={resolvedImages[item.imagePath]}
                      alt={
                        item.source === "webcam_distracted"
                          ? "webcam distracted capture"
                          : "trigger capture"
                      }
                    />
                  ) : (
                    <p className="small-note">Image unavailable</p>
                  )}
                </li>
              ))
            )}
          </ul>
        </article>
      </div>

      <article>
        <h4>Flashcards</h4>
        <ul className="flashcard-list">
          {report.flashcards.map((card) => (
            <li key={card.id ?? `${card.createdTs}-${card.question}`}>
              <p>
                <strong>Q:</strong> {card.question}
              </p>
              <p>
                <strong>A:</strong> {card.answer}
              </p>
            </li>
          ))}
        </ul>
      </article>
    </section>
  );
};
