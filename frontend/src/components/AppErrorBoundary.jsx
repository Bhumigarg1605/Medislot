import { Component } from 'react';
import { Link } from 'react-router-dom';

export default class AppErrorBoundary extends Component {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return <main role="alert" className="mx-auto grid min-h-[65vh] max-w-3xl place-items-center px-4 py-12">
      <section className="w-full rounded-3xl border border-rose-200 bg-white p-8 text-center shadow-soft">
        <p className="text-xs font-bold uppercase tracking-[.16em] text-rose-700">Dashboard could not load</p>
        <h1 className="mt-3 text-2xl font-bold text-ink">Something went wrong while opening this page.</h1>
        <p className="mx-auto mt-2 max-w-lg text-sm leading-6 text-slate-600">Your sign-in is still available. Reload this page or return to your dashboard.</p>
        <div className="mt-6 flex justify-center gap-3"><button onClick={() => window.location.reload()} className="rounded-xl bg-teal px-4 py-2.5 text-sm font-bold text-white">Reload page</button><Link to="/" className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-bold text-slate-700">Home</Link></div>
      </section>
    </main>;
  }
}
