import { DateTime } from 'luxon';
import type { SchedulingView } from '../api';

const shortDay = new Intl.DateTimeFormat('it-IT', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Europe/Rome' });

export function SendForecast({ days: forecastDays }: { days: SchedulingView['days'] }) {
  const count = new Map(forecastDays.map((row) => [row.date, row.count]));
  const today = DateTime.now().setZone('Europe/Rome').startOf('day');
  const days = Array.from({ length: 7 }, (_, i) => today.plus({ days: i }));
  for (const day of forecastDays) if (day.date > days[6]!.toISODate()!) days.push(DateTime.fromISO(day.date, { zone: 'Europe/Rome' }));
  return (
    <section className="panel forecast" aria-label="Previsione invii">
      <div><h3>Previsione invii</h3><span className="muted small">Ora italiana · prossimi 14 giorni</span></div>
      <dl>
        {days.map((day, i) => <div key={day.toISODate()}><dt>{i === 0 ? 'Oggi' : shortDay.format(day.toJSDate())}</dt><dd>{count.get(day.toISODate()!) ?? 0}</dd></div>)}
      </dl>
    </section>
  );
}
