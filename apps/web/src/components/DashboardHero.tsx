import { PlusPlayIcon, ReportsIcon } from './Icons.tsx';

interface DashboardHeroProps {
  onAnalyzeWebsite: () => void;
  onViewReports: () => void;
}

export function DashboardHero({
  onAnalyzeWebsite,
  onViewReports,
}: DashboardHeroProps) {
  return (
    <section className="dashboard-hero" aria-labelledby="hero-heading">
      <div className="dashboard-hero-content">
        <h1 id="hero-heading" className="dashboard-hero-title">
          Website Quality Overview
        </h1>
        <p className="dashboard-hero-description">
          AutoQA automatically inspects your website for accessibility issues,
          broken links, and usability problems. Get clear, actionable insights
          to improve your website quality.
        </p>
        <div className="dashboard-hero-actions">
          <button
            type="button"
            className="btn btn--primary"
            onClick={onAnalyzeWebsite}
          >
            <PlusPlayIcon />
            Analyze a Website
          </button>
          <button
            type="button"
            className="btn"
            onClick={onViewReports}
          >
            <ReportsIcon />
            View Reports
          </button>
        </div>
      </div>
    </section>
  );
}
