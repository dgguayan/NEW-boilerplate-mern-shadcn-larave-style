export const HEALTH_BANDS = { healthy: 70, attention: 40 };

const bandOf = (score) => (score >= HEALTH_BANDS.healthy ? 'healthy' : score >= HEALTH_BANDS.attention ? 'attention' : 'at_risk');
const SENTIMENT_POINTS = { happy: 15, neutral: 8, at_risk: 0 };

// Pure: the caller supplies the measured inputs. Points are whole numbers that sum to the score.
export function healthScore({
  daysSinceContact, overdueAmount = 0, outstandingAmount = 0,
  projectsOnTrack = 0, projectsLate = 0, openDeals = 0, sentiment = 'neutral', money = true,
}) {
  let contact = 0;
  if (daysSinceContact != null) {
    if (daysSinceContact <= 14) contact = 30;
    else if (daysSinceContact < 90) contact = Math.round(30 * (90 - daysSinceContact) / 76);
  }
  const overdue = overdueAmount > 0 && (outstandingAmount <= 0 || overdueAmount > outstandingAmount * 0.3);
  const invoices = overdue ? 0 : overdueAmount > 0 ? 12 : 25;
  const totalProjects = projectsOnTrack + projectsLate;
  const projects = totalProjects ? Math.round(20 * projectsOnTrack / totalProjects) : 20;
  const pipeline = openDeals > 0 ? 10 : 0;
  const mood = SENTIMENT_POINTS[sentiment] ?? SENTIMENT_POINTS.neutral;
  const factors = [
    { key: 'contact', label: 'Recent contact', points: contact, max: 30 },
    { key: 'invoices', label: 'Invoices paid on time', points: invoices, max: 25 },
    { key: 'projects', label: 'Projects on track', points: projects, max: 20 },
    { key: 'pipeline', label: 'Open deals', points: pipeline, max: 10 },
    { key: 'sentiment', label: 'Sentiment', points: mood, max: 15 },
  ];
  // Without money (role user) the invoices factor is left out and the rest is rescaled to 0-100,
  // so neither the score nor the band can reveal whether an invoice is overdue.
  if (!money) {
    const shown = factors.filter((f) => f.key !== 'invoices');
    const score = Math.round((shown.reduce((n, f) => n + f.points, 0) / 75) * 100);
    return { score, band: bandOf(score), factors: shown };
  }
  const score = factors.reduce((n, f) => n + f.points, 0);
  return { score, band: bandOf(score), factors };
}
