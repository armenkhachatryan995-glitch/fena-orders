import { NavLink, Outlet } from 'react-router-dom';
import { useSession } from '../lib/session';

const navClass = ({ isActive }: { isActive: boolean }) =>
  isActive ? 'nav-link nav-link-active' : 'nav-link';

/** Header with navigation, shared by every page. */
export function Layout() {
  const { email, signOut } = useSession();

  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="site-header">
        <div className="site-header-inner">
          <span className="brand">Orders demo</span>
          <nav className="nav" aria-label="Main">
            <NavLink to="/" end className={navClass}>
              Shop
            </NavLink>
            <NavLink to="/orders" className={navClass}>
              My orders
            </NavLink>
            <NavLink to="/system" className={navClass}>
              System
            </NavLink>
          </nav>
          {email && (
            <div className="session">
              <span className="session-email">{email}</span>
              <button type="button" className="button button-quiet" onClick={signOut}>
                Switch customer
              </button>
            </div>
          )}
        </div>
      </header>
      <main id="main" className="page">
        <Outlet />
      </main>
    </>
  );
}
