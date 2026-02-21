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
        Session #{report.sessionId} · {new Date(report.startedAt).toLocaleString()} to {new Date(report.endedAt).toLocaleString()}
      </p>

      <div className="report-columns">
        <article>
          <h4>Timeline Segments</h4>
          <ul className="timeline-list">
            {report.distractedSegments.map((segment) => (
              <li key={`d-${segment.id ?? segment.startTs}`}>
                DISTRACTED · {formatTs(segment.startTs)} - {formatTs(segment.endTs)} ({durationLabel(segment)})
              </li>
            ))}
            {report.stuckSegments.map((segment) => (
              <li key={`s-${segment.id ?? segment.startTs}`}>
                STUCK · {formatTs(segment.startTs)} - {formatTs(segment.endTs)} ({durationLabel(segment)})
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
                  <img
                    className="thumbnail"
                    src={`file://${context.screenshotPathOptional}`}
                    alt="stuck context screenshot"
                  />
                ) : null}
              </li>
            ))}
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
