import React from 'react';

export const NotFound404: React.FC = () => {
  return (
    <div className="min-h-screen bg-[#121212] text-slate-100 flex flex-col items-center justify-center px-6 text-center font-['Poppins',sans-serif]">
      <p className="text-7xl font-black text-[#FFD700] font-['Montserrat'] tracking-tight mb-4">
        404
      </p>
      <h1 className="text-xl sm:text-2xl font-bold text-white mb-2">
        Page introuvable
      </h1>
      <p className="text-sm text-slate-400 max-w-md mb-8">
        La ressource demandée n&apos;existe pas ou a été déplacée.
      </p>
      <a
        href="/"
        className="px-6 py-3 rounded-full bg-[#FFD700] text-[#121212] font-bold text-xs uppercase tracking-widest hover:bg-yellow-400 transition-colors"
      >
        Retour à l&apos;accueil
      </a>
    </div>
  );
};
