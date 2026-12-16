import { BACKEND_URL } from "../services/api-client";
import "../styles/HomePage.css";

const navigation = ["Find a doctor", "Our services", "Patients & visitors", "About us"];

const shortcuts = [
  ["♧", "Find your specialist", "The right expert, right here."],
  ["▣", "Plan your visit", "Everything you need to feel ready."],
  ["⌖", "Find a location", "Exceptional care, close to home."],
];

const services = [
  ["Primary care", "Your lifelong partner in health."],
  ["Heart & vascular", "Expert care for a stronger heart."],
  ["Women’s health", "Personal care through every chapter."],
  ["Orthopedics", "Helping you move forward."],
];

export default function HomePage() {
  return <div className="public-home" lang="en">
    <header>
      <div className="public-home-strip">
        <div className="public-home-width">
          <span>Here for you. Every day, at every stage.</span>
          <div><span>24/7 emergency care</span><span>Patient portal</span></div>
        </div>
      </div>
      <div className="public-home-header">
        <div className="public-home-width public-home-nav">
          <div className="public-home-brand">
            <span className="public-home-mark" aria-hidden="true"><i /><i /><i /><i /></span>
            <div>everwell<small>Hospital &amp; Health</small></div>
          </div>
          <nav className="public-home-menu" aria-label="Main navigation">
            {navigation.map((label) => <button key={label} type="button" disabled>{label}</button>)}
          </nav>
          <nav className="public-home-auth" aria-label="บัญชีผู้ใช้" lang="th">
            <a className="public-home-button" href={`${BACKEND_URL}/auth/register`}>ลงทะเบียน</a>
            <a className="public-home-button public-home-primary" href={`${BACKEND_URL}/auth/login`}>เข้าสู่ระบบ</a>
          </nav>
        </div>
      </div>
    </header>

    <main>
      <section className="public-home-width public-home-hero">
        <div className="public-home-intro">
          <p className="public-home-eyebrow">Welcome to Everwell Hospital</p>
          <h1>Expert care.<br />A human touch.</h1>
          <p className="public-home-description">Your health is personal. Your care should be, too. Discover compassionate experts who put you and your family at the heart of everything they do.</p>
          <div className="public-home-actions">
            <button type="button" className="public-home-button public-home-primary" disabled>Book an appointment</button>
            <button type="button" className="public-home-button" disabled>Find a doctor</button>
          </div>
          <p className="public-home-note"><strong>Accepting new patients</strong><span aria-hidden="true"> · </span>Care for every generation</p>
        </div>
        <figure className="public-home-photo">
          <img src="/home-consultation.jpg" alt="A doctor talking with an older patient" width="1280" height="1113" fetchPriority="high" />
          <figcaption><strong>Good health starts with trust.</strong><span>A team that knows you. Care that fits.</span></figcaption>
        </figure>
      </section>

      <div className="public-home-shortcuts">
        <div className="public-home-width">
          {shortcuts.map(([icon, title, description]) => <button type="button" key={title} disabled>
            <span className="public-home-icon" aria-hidden="true">{icon}</span>
            <span><strong>{title}</strong><small>{description}</small></span>
            <span className="public-home-arrow" aria-hidden="true">→</span>
          </button>)}
        </div>
      </div>

      <section className="public-home-width public-home-services">
        <div className="public-home-services-heading">
          <div>
            <p className="public-home-eyebrow">Care built around you</p>
            <h2>Here for every part of your health.</h2>
          </div>
          <button type="button" disabled>Explore all services <span aria-hidden="true">→</span></button>
        </div>
        <ul>{services.map(([title, description], index) => <li key={title}>
          <span aria-hidden="true">0{index + 1}</span><h3>{title}</h3><p>{description}</p>
        </li>)}</ul>
      </section>
    </main>
  </div>;
}
