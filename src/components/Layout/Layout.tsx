// components/Layout/Layout.tsx
import React, { useState, useEffect } from 'react';
import { Outlet } from 'react-router-dom';
import Header from './Header';
import Sidebar from './Sidebar';
import { useAuth } from '../../hooks/useAuth';

const Layout: React.FC = () => {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const { user, signOut, signIn } = useAuth();

  const handleMenuClick = () => {
    setSidebarOpen(!sidebarOpen);
  };

  const handleCloseSidebar = () => {
    setSidebarOpen(false);
  };

  // Close sidebar when clicking outside on mobile
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (sidebarOpen && window.innerWidth < 1024) {
        const target = event.target as Element;
        const sidebar = document.getElementById('mobile-sidebar');
        const menuButton = document.querySelector('[aria-label="Toggle menu"]');
        
        // Close if clicked outside sidebar and not on menu button
        if (sidebar && !sidebar.contains(target) && !menuButton?.contains(target)) {
          handleCloseSidebar();
        }
      }
    };

    if (sidebarOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [sidebarOpen]);

  return (
    <div className="flex h-screen overflow-hidden bg-[#FAF3EA]">
      {/* Sidebar Container */}
      <div className={`
        ${sidebarOpen ? 'fixed inset-y-0 left-0 w-72 z-50' : 'hidden'} 
        lg:block lg:relative lg:w-72 lg:flex-shrink-0 lg:z-auto
        transition-all duration-300 ease-in-out
      `}>
        <Sidebar 
          user={user} 
          isOpen={sidebarOpen} 
          onClose={handleCloseSidebar}
        />
      </div>

      {/* Main Content Area */}
      <div className="flex flex-col flex-1 min-w-0 overflow-hidden">
        {/* Header */}
        <Header
          user={user}
          onMenuClick={handleMenuClick}
          onSignOut={signOut}
          onSignIn={signIn}
        />
        
        {/* Page Content with Fakultas Vokasi Stopmap background & edge-only Kawung pattern */}
        <main className="relative flex-1 overflow-y-auto overflow-x-hidden bg-gradient-to-b from-[#FAF3EA] via-[#F5E7D6] to-[#F0D5B8]">
          {/* Edge-only Kawung pattern (subtle at corners/edges, clean center) */}
          <div
            aria-hidden="true"
            className="pointer-events-none fixed inset-0 lg:left-72 top-16 z-0 opacity-20"
            style={{
              backgroundImage: "url('/pattern_kawung.svg')",
              backgroundSize: '140px 140px',
              backgroundRepeat: 'repeat',
              maskImage: 'radial-gradient(ellipse 75% 70% at 50% 45%, transparent 55%, black 100%)',
              WebkitMaskImage: 'radial-gradient(ellipse 75% 70% at 50% 45%, transparent 55%, black 100%)',
            }}
          />
          <div className="relative z-10 min-h-full w-full min-w-0 px-4 sm:px-6 lg:px-10 py-6 sm:py-8">
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
};

export default Layout;
