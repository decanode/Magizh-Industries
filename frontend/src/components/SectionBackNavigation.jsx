import { useEffect, useRef } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { backTarget } from './backRules';

// Makes the browser's Back button go up one level inside the Employee and Time section (see backRules.js).
// Renders nothing; it sits inside the router and watches page changes.
const SectionBackNavigation = () => {
  const location = useLocation();
  const type = useNavigationType();
  const navigate = useNavigate();
  const previous = useRef({ path: location.pathname, index: window.history.state?.idx });

  useEffect(() => {
    const from = previous.current;
    const index = window.history.state?.idx;
    previous.current = { path: location.pathname, index };

    // 'POP' is Back or Forward. The history position tells them apart; if it is unknown, treat it as Back.
    const wentBack = type === 'POP' && !(index > from.index);
    const target = backTarget(from.path, location.pathname, wentBack);
    if (target) navigate(target, { replace: true });
  }, [location, type, navigate]);

  return null;
};

export default SectionBackNavigation;
