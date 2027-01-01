import React from 'react';

interface VokasiBackgroundProps {
  children: React.ReactNode;
  className?: string;
}

const VokasiBackground: React.FC<VokasiBackgroundProps> = ({ children, className = '' }) => {
  return (
    <div className={`relative min-h-screen w-full overflow-x-hidden bg-gradient-to-b from-[#FAF3EA] via-[#F5E7D6] to-[#F0D5B8] ${className}`}>
      {/* Edge-only Kawung pattern */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-0 opacity-20"
        style={{
          backgroundImage: "url('/pattern_kawung.svg')",
          backgroundSize: '140px 140px',
          backgroundRepeat: 'repeat',
          maskImage: 'radial-gradient(ellipse 75% 70% at 50% 45%, transparent 55%, black 100%)',
          WebkitMaskImage: 'radial-gradient(ellipse 75% 70% at 50% 45%, transparent 55%, black 100%)',
        }}
      />
      <div className="relative z-10 min-h-screen px-4 sm:px-6 lg:px-10 py-6 sm:py-8">
        {children}
      </div>
    </div>
  );
};

export default VokasiBackground;
