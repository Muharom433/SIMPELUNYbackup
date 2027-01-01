import React, { useState, useEffect, useCallback } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
  Building, Eye, EyeOff, User, Lock, LogIn, Shield,
  Globe, ArrowRight, Home,
  X, RefreshCw, Key, Info, Lightbulb, Zap
} from 'lucide-react';
import { useAuth } from '../../hooks/useAuth';
import { useLanguage } from '../../contexts/LanguageContext';
import { useSystemBranding } from '../../contexts/SystemSettingsContext';
import toast from 'react-hot-toast';
import { useNavigate } from 'react-router-dom';
import VokasiBackground from '../Layout/VokasiBackground';

const signInSchema = z.object({
  username: z.string().min(3, 'Username must be at least 3 characters'),
  password: z.string().min(6, 'Password must be at least 6 characters'),
  captcha: z.string().min(4, 'Please enter the captcha code'),
});

type SignInForm = z.infer<typeof signInSchema>;

const AuthForm: React.FC = () => {
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [captchaCode, setCaptchaCode] = useState('');
  const [showLoginInfo, setShowLoginInfo] = useState(true);

  const { signIn } = useAuth();
  const { getText, currentLanguage, setLanguage } = useLanguage();
  const { system_name, system_logo, developer_name, system_version } = useSystemBranding();
  const navigate = useNavigate();

  const signInForm = useForm<SignInForm>({
    resolver: zodResolver(signInSchema),
    defaultValues: {
      username: '',
      password: '',
      captcha: ''
    }
  });

  // Generate captcha code
  const generateCaptcha = useCallback(() => {
    const characters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    let result = '';
    for (let i = 0; i < 6; i++) {
      result += characters.charAt(Math.floor(Math.random() * characters.length));
    }
    setCaptchaCode(result);
    signInForm.setValue('captcha', '');
  }, [signInForm]);

  useEffect(() => {
    generateCaptcha();
  }, [generateCaptcha]);

  const verifyCaptcha = (inputCaptcha: string) => {
    return inputCaptcha.toUpperCase() === captchaCode.toUpperCase();
  };

  const handleSignIn = async (data: SignInForm) => {
    if (!verifyCaptcha(data.captcha)) {
      toast.error(getText('Invalid captcha code', 'Kode captcha tidak valid'));
      generateCaptcha();
      return;
    }

    setLoading(true);
    try {
      const result = await signIn(data.username, data.password);
      if (result.error) {
        toast.error(result.error.message || getText('Failed to sign in', 'Gagal masuk'));
        generateCaptcha();
      } else {
        toast.success(getText('Welcome back!', 'Selamat datang kembali!'));
        navigate('/');
      }
    } catch (error) {
      toast.error(getText('An unexpected error occurred during sign in', 'Terjadi kesalahan tak terduga saat masuk'));
      generateCaptcha();
    } finally {
      setLoading(false);
    }
  };

  return (
    <VokasiBackground className="flex items-center justify-center p-4">
      {/* Language Switcher */}
      <div className="absolute top-6 right-6 z-20">
        <button
          onClick={() => setLanguage(currentLanguage === 'en' ? 'id' : 'en')}
          className="flex items-center space-x-2 px-4 py-2 bg-white/95 backdrop-blur-sm rounded-full shadow-md hover:shadow-lg transition-all duration-200 border border-[#DAA06D]/45 hover:border-[#8C5830]"
        >
          <Globe className="h-4 w-4 text-[#8C5830]" />
          <span className="text-sm font-semibold text-[#6B3F1D]">
            {currentLanguage === 'en' ? '🇮🇩 ID' : '🇬🇧 EN'}
          </span>
        </button>
      </div>

      {/* Back to Home Button */}
      <div className="absolute top-6 left-6 z-20">
        <button
          onClick={() => navigate('/')}
          className="flex items-center space-x-2 px-4 py-2 bg-white/95 backdrop-blur-sm rounded-full shadow-md hover:shadow-lg transition-all duration-200 border border-[#DAA06D]/45 hover:border-[#8C5830]"
        >
          <Home className="h-4 w-4 text-[#8C5830]" />
          <span className="text-sm font-semibold text-[#6B3F1D]">
            {getText('Home', 'Beranda')}
          </span>
        </button>
      </div>

      <div className="relative z-10 w-full max-w-md pt-12 sm:pt-4">
        {/* Header */}
        <div className="text-center mb-6">
          {system_logo ? (
            <img src={system_logo} alt="Logo" className="h-20 w-20 mx-auto mb-4 object-contain" />
          ) : (
            <Building className="h-20 w-20 mx-auto mb-4 text-[#8C5830]" />
          )}
          <h2 className="text-3xl sm:text-4xl font-bold bg-gradient-to-r from-[#8C5830] via-[#A66D3F] to-[#C48A54] bg-clip-text text-transparent mb-2">
            {system_name || 'SIMPEL Kuliah'}
          </h2>
          <p className="mt-1 text-sm text-[#6B3F1D]/80 max-w-md mx-auto font-medium">
            {getText('Login to access more menu', 'Masuk untuk mengakses menu khusus')}
          </p>
        </div>

        {/* Login Information Card */}
        {showLoginInfo && (
          <div className="bg-white/90 backdrop-blur-sm rounded-2xl p-5 border border-[#DAA06D]/45 shadow-md relative overflow-hidden mb-6">
            <button
              onClick={() => setShowLoginInfo(false)}
              className="absolute top-3 right-3 p-1 text-gray-400 hover:text-[#6B3F1D] rounded-full hover:bg-[#FAF3EA] transition-all duration-200"
            >
              <X className="h-4 w-4" />
            </button>

            <div className="relative z-10">
              <div className="flex items-center space-x-3 mb-3">
                <div className="h-9 w-9 bg-gradient-to-r from-[#8C5830] to-[#B47A4B] rounded-xl flex items-center justify-center shadow-sm">
                  <Lightbulb className="h-4 w-4 text-white" />
                </div>
                <h3 className="font-bold text-[#6B3F1D] text-base">
                  {getText('Attention', 'Pengumuman')}
                </h3>
              </div>

              <div className="bg-[#FAF3EA] border border-[#DAA06D]/40 rounded-xl p-3.5">
                <div className="flex items-start space-x-3">
                  <div className="h-7 w-7 bg-[#8C5830] rounded-lg flex items-center justify-center flex-shrink-0 mt-0.5">
                    <Info className="h-4 w-4 text-white" />
                  </div>
                  <div className="flex-1">
                    <h4 className="font-bold text-[#6B3F1D] mb-1 text-sm">
                      {getText('No Login Required for Borrowing!', 'Tidak Perlu Login untuk Meminjam!')}
                    </h4>
                    <p className="text-gray-700 text-xs leading-relaxed">
                      {getText(
                        'You can borrow rooms and equipment without logging in or registering. Simply fill out the available form. Login is only needed to access other menu features.',
                        'Anda dapat meminjam ruangan dan peralatan tanpa perlu login atau register. Cukup isi formulir yang tersedia. Login hanya diperlukan untuk mengakses fitur menu lainnya.'
                      )}
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Auth Card */}
        <div className="bg-white/95 backdrop-blur-md py-8 px-6 shadow-xl rounded-3xl border border-[#DAA06D]/35 relative overflow-hidden">
          <div className="absolute top-0 left-0 right-0 h-1.5 bg-gradient-to-r from-[#8C5830] via-[#B47A4B] to-[#DAA06D]"></div>

          {/* Sign In Form */}
          <form onSubmit={signInForm.handleSubmit(handleSignIn)} className="space-y-5">
            <div>
              <label className="block text-sm font-semibold text-gray-700 mb-2">
                {getText('Username', 'Nama Pengguna')}
              </label>
              <div className="relative">
                <User className="absolute left-3.5 top-1/2 transform -translate-y-1/2 h-5 w-5 text-[#8C5830]/70" />
                <input
                  {...signInForm.register('username')}
                  type="text"
                  placeholder={getText("Enter your username", "Masukkan nama pengguna Anda")}
                  className="w-full pl-11 pr-4 py-3.5 bg-white border border-gray-200 rounded-xl shadow-sm focus:outline-none focus:ring-2 focus:ring-[#B47A4B]/40 focus:border-[#8C5830] transition-all duration-200 text-base"
                />
              </div>
              {signInForm.formState.errors.username && (
                <p className="mt-2 text-sm text-red-600 font-medium">
                  {signInForm.formState.errors.username.message}
                </p>
              )}
            </div>

            <div>
              <label className="block text-sm font-semibold text-gray-700 mb-2">
                {getText('Password', 'Kata Sandi')}
              </label>
              <div className="relative">
                <Lock className="absolute left-3.5 top-1/2 transform -translate-y-1/2 h-5 w-5 text-[#8C5830]/70" />
                <input
                  {...signInForm.register('password')}
                  type={showPassword ? 'text' : 'password'}
                  placeholder={getText("Enter your password", "Masukkan kata sandi Anda")}
                  className="w-full pl-11 pr-12 py-3.5 bg-white border border-gray-200 rounded-xl shadow-sm focus:outline-none focus:ring-2 focus:ring-[#B47A4B]/40 focus:border-[#8C5830] transition-all duration-200 text-base"
                />
                <button
                  type="button"
                  className="absolute inset-y-0 right-0 pr-3.5 flex items-center"
                  onClick={() => setShowPassword(!showPassword)}
                >
                  {showPassword ? (
                    <EyeOff className="h-5 w-5 text-gray-400 hover:text-[#6B3F1D] transition-colors" />
                  ) : (
                    <Eye className="h-5 w-5 text-gray-400 hover:text-[#6B3F1D] transition-colors" />
                  )}
                </button>
              </div>
              {signInForm.formState.errors.password && (
                <p className="mt-2 text-sm text-red-600 font-medium">
                  {signInForm.formState.errors.password.message}
                </p>
              )}
            </div>

            {/* Captcha Section for Sign In */}
            <div>
              <label className="block text-sm font-semibold text-gray-700 mb-2">
                {getText('Enter Captcha Code', 'Masukkan Kode Captcha')}
              </label>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="order-2 md:order-1">
                  <div className="relative">
                    <Shield className="absolute left-3.5 top-1/2 transform -translate-y-1/2 h-5 w-5 text-[#8C5830]/70" />
                    <input
                      {...signInForm.register('captcha')}
                      type="text"
                      placeholder={getText("Enter the code", "Masukkan kode")}
                      className="w-full pl-11 pr-4 py-3.5 bg-white border border-gray-200 rounded-xl shadow-sm focus:outline-none focus:ring-2 focus:ring-[#B47A4B]/40 focus:border-[#8C5830] transition-all duration-200 uppercase tracking-widest text-base"
                      maxLength={6}
                    />
                  </div>
                  {signInForm.formState.errors.captcha && (
                    <p className="mt-2 text-sm text-red-600 font-medium">
                      {signInForm.formState.errors.captcha.message}
                    </p>
                  )}
                </div>
                <div className="order-1 md:order-2">
                  <div className="bg-[#FAF3EA] rounded-xl p-3.5 border-2 border-dashed border-[#DAA06D]/60 relative overflow-hidden h-full flex items-center">
                    <div className="relative z-10 flex items-center justify-between w-full">
                      <span className="text-2xl font-bold text-[#6B3F1D] tracking-widest font-mono select-none">
                        {captchaCode}
                      </span>
                      <button
                        type="button"
                        onClick={generateCaptcha}
                        className="p-2 text-[#8C5830] hover:text-[#6B3F1D] hover:bg-white/70 rounded-lg transition-all duration-200"
                        title={getText("Refresh Captcha", "Refresh Captcha")}
                      >
                        <RefreshCw className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full group relative flex justify-center items-center space-x-3 py-3.5 px-6 border border-transparent rounded-2xl text-sm font-bold text-white bg-gradient-to-r from-[#8C5830] via-[#A66D3F] to-[#C48A54] hover:from-[#7A4924] hover:to-[#B47A4B] focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-[#8C5830] disabled:opacity-50 disabled:cursor-not-allowed transition-all duration-200 shadow-lg hover:shadow-xl"
            >
              <LogIn className="h-5 w-5" />
              <span>{loading ? getText('Signing In...', 'Masuk...') : getText('Sign In', 'Masuk')}</span>
              {!loading && <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-1" />}
            </button>
          </form>
        </div>

        {/* Footer */}
        <div className="mt-8 text-center">
          <p className="text-xs text-[#6B3F1D]/70 mb-1.5">{getText('Develop by', 'Dikembangkan oleh')}</p>
          <div className="flex items-center justify-center space-x-2">
            <Zap className="h-4 w-4 text-[#8C5830]" />
            <span className="text-sm font-bold text-[#6B3F1D]">
              {developer_name || 'SIMPEL UNY'}
            </span>
          </div>
          <p className="text-xs text-[#6B3F1D]/60 mt-1">{getText('Version', 'Versi')} {system_version || '1.0.0'}</p>
        </div>
      </div>
    </VokasiBackground>
  );
};

export default AuthForm;