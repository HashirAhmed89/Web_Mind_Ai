import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import {
  BrandIcon,
  CpuIcon,
  GlobeIcon,
  LayersIcon,
  SearchIcon,
  ShieldIcon,
  SparkIcon,
} from '../components/Icons';

const STEPS = [
  {
    number: '1',
    title: 'Submit a Website',
    description: 'Add any public HTTP or HTTPS website URL. Built-in SSRF validation protects every request.',
  },
  {
    number: '2',
    title: 'Extract & Clean Content',
    description: 'Pages are crawled, stripped of scripts and boilerplate, normalized, and split into overlapping chunks.',
  },
  {
    number: '3',
    title: 'Index with Embeddings',
    description: 'Semantic vector embeddings are generated using nomic-embed-text and stored securely per user.',
  },
  {
    number: '4',
    title: 'Ask Grounded Questions',
    description: 'RAG retrieves the most relevant chunks and answers via a fine-tuned Qwen2.5-0.5B model with sources.',
  },
];

const FEATURES = [
  {
    icon: SearchIcon,
    title: 'Retrieval-Augmented Generation',
    description: 'Answers are grounded exclusively in retrieved website content, with similarity scores and source excerpts.',
  },
  {
    icon: SparkIcon,
    title: 'Fine-Tuned Local LLM',
    description: 'Powered by your Qwen2.5-0.5B LoRA fine-tuned model served through Ollama for fast, accurate Q&A.',
  },
  {
    icon: CpuIcon,
    title: 'LangGraph Agentic Workflows',
    description: 'Automated multi-agent pipeline handles extraction, cleaning, chunking, embedding, and evaluation.',
  },
  {
    icon: ShieldIcon,
    title: 'Security-First Architecture',
    description: 'JWT authentication, strict per-user authorization, SSRF protection, and prompt-injection defenses.',
  },
  {
    icon: LayersIcon,
    title: 'Smart Chunking & Metadata',
    description: 'Preserves headings and page URLs across chunks so every answer traces back to its exact origin.',
  },
  {
    icon: GlobeIcon,
    title: 'Static & JS-Rendered Sites',
    description: 'Supports fast HTML extraction with optional headless browser fallback for dynamic websites.',
  },
];

export const Landing = () => {
  const { isAuthenticated } = useAuth();

  return (
    <div className="landing">
      <header className="landing-nav">
        <div className="landing-nav-inner">
          <Link to="/" className="brand">
            <span className="brand-mark">
              <BrandIcon size={18} />
            </span>
            <span>WebMind AI</span>
          </Link>
          <div className="landing-nav-actions">
            {isAuthenticated ? (
              <Link to="/dashboard" className="btn btn-primary btn-sm">
                Open Dashboard
              </Link>
            ) : (
              <>
                <Link to="/login" className="btn btn-ghost btn-sm">
                  Log in
                </Link>
                <Link to="/register" className="btn btn-primary btn-sm">
                  Create account
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      <main>
        <section className="landing-hero">
          <div className="landing-hero-inner">
            <span className="hero-pill">
              <SparkIcon size={14} />
              RAG + Fine-Tuned Qwen2.5 + LangGraph
            </span>
            <h1 className="hero-title">
              Turn any website into an intelligent Q&amp;A assistant
            </h1>
            <p className="hero-subtitle">
              WebMind AI extracts, cleans, and indexes website content so you can ask accurate,
              source-backed questions with full data isolation and enterprise-grade security.
            </p>
            <div className="hero-cta">
              <Link to={isAuthenticated ? '/chat' : '/register'} className="btn btn-primary btn-lg">
                {isAuthenticated ? 'Go to AI Chat' : 'Get started free'}
              </Link>
              <Link to={isAuthenticated ? '/websites' : '/login'} className="btn btn-secondary btn-lg">
                {isAuthenticated ? 'Manage Websites' : 'Sign in'}
              </Link>
            </div>
          </div>
        </section>

        <section className="landing-section">
          <div className="section-header">
            <h2 className="section-title">How WebMind AI works</h2>
            <p className="section-subtitle">
              From raw URL to verified, cited answers in four automated stages.
            </p>
          </div>
          <div className="steps-grid">
            {STEPS.map((step) => (
              <div key={step.number} className="step-card">
                <div className="step-number">{step.number}</div>
                <h3>{step.title}</h3>
                <p>{step.description}</p>
              </div>
            ))}
          </div>
        </section>

        <div className="landing-section-alt">
          <section className="landing-section">
            <div className="section-header">
              <h2 className="section-title">Built for accuracy and security</h2>
              <p className="section-subtitle">
                Every layer of the backend and AI pipeline is designed for reliable, private website intelligence.
              </p>
            </div>
            <div className="features-grid">
              {FEATURES.map((feature) => {
                const Icon = feature.icon;
                return (
                  <div key={feature.title} className="feature-card">
                    <div className="feature-icon">
                      <Icon size={20} />
                    </div>
                    <h3>{feature.title}</h3>
                    <p>{feature.description}</p>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      </main>

      <footer className="landing-footer">
        <strong>WebMind AI</strong> &mdash; AI-Powered Website Question Answering Platform
      </footer>
    </div>
  );
};

export default Landing;
