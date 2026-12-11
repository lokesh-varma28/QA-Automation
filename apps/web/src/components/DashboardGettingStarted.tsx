import { GlobeIcon, PlusPlayIcon, ReportsIcon } from './Icons.tsx';

interface DashboardGettingStartedProps {
  onAnalyzeWebsite: () => void;
}

export function DashboardGettingStarted({
  onAnalyzeWebsite,
}: DashboardGettingStartedProps) {
  const steps = [
    {
      icon: <GlobeIcon />,
      title: 'Enter your website URL',
      description: 'Provide the web address you want AutoQA to analyze.',
    },
    {
      icon: <PlusPlayIcon />,
      title: 'AutoQA inspects your website',
      description: 'Our system automatically tests accessibility, links, and usability.',
    },
    {
      icon: <ReportsIcon />,
      title: 'Understand your quality report',
      description: 'Review clear findings and recommendations to improve your site.',
    },
  ];

  return (
    <section className="dashboard-getting-started" aria-labelledby="getting-started-heading">
      <div className="dashboard-getting-started-header">
        <h2 id="getting-started-heading" className="dashboard-section-title">
          Getting Started with AutoQA
        </h2>
        <p className="dashboard-section-description">
          Follow these simple steps to analyze your website quality
        </p>
      </div>

      <div className="getting-started-steps">
        {steps.map((step, index) => (
          <div key={index} className="getting-started-step">
            <div className="getting-started-step-icon">
              <div className="getting-started-step-number">{index + 1}</div>
              <div className="getting-started-step-icon-graphic">{step.icon}</div>
            </div>
            <div className="getting-started-step-content">
              <h3 className="getting-started-step-title">{step.title}</h3>
              <p className="getting-started-step-description">{step.description}</p>
            </div>
          </div>
        ))}
      </div>

      <div className="getting-started-cta">
        <button
          type="button"
          className="btn btn--primary"
          onClick={onAnalyzeWebsite}
        >
          <PlusPlayIcon />
          Analyze Your First Website
        </button>
      </div>
    </section>
  );
}
