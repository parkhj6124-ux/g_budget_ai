import React, { useState, useEffect, useMemo } from 'react';
import { 
  auth, db, googleProvider, OperationType, handleFirestoreError, testConnection 
} from './lib/firebase';
import { 
  signInWithPopup, signOut, onAuthStateChanged, User 
} from 'firebase/auth';
import { 
  doc, setDoc, getDoc, collection, onSnapshot, query, orderBy, addDoc, deleteDoc, updateDoc
} from 'firebase/firestore';
import { Transaction, UserProfile, CATEGORIES, TransactionType } from './types';
import { analyzeSpending, generateWeeklyReport } from './lib/gemini';
import { motion, AnimatePresence } from 'motion/react';
import ReactMarkdown from 'react-markdown';
import { 
  PlusCircle, Wallet, TrendingUp, TrendingDown, LogOut, 
  ChevronRight, Sparkles, Trash2, PieChart as PieChartIcon, 
  Settings, X, Loader2, Menu, Bell, Clock, Repeat, CheckCircle2, CalendarCheck2, ArrowUpRight,
  Calendar as CalendarIcon, Trophy, Heart, Zap, ChevronLeft
} from 'lucide-react';
import { format, startOfMonth, endOfMonth, eachDayOfInterval, isSameDay, getDay, addMonths, subMonths } from 'date-fns';
import { ko } from 'date-fns/locale';
import { 
  PieChart, Pie, Cell, ResponsiveContainer, Tooltip 
} from 'recharts';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { ErrorBoundary } from './components/ErrorBoundary';

/**
 * Utility for Tailwind class merging
 */
function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

const COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899'];

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [customCategories, setCustomCategories] = useState<{ expense: { name: string, icon: string }[], income: { name: string, icon: string }[] }>({
    expense: CATEGORIES.expense,
    income: CATEGORIES.income
  });
  const [aiAdvice, setAiAdvice] = useState<string>('');
  const [analyzing, setAnalyzing] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showSidebar, setShowSidebar] = useState(false);
  const [isAuthReady, setIsAuthReady] = useState(false);
  const [isRecurring, setIsRecurring] = useState(false);
  const [showWeeklyModal, setShowWeeklyModal] = useState(false);
  const [isGeneratingWeekly, setIsGeneratingWeekly] = useState(false);
  const [currentMonth, setCurrentMonth] = useState(new Date());
  const [selectedDate, setSelectedDate] = useState<Date | null>(new Date());

  // Notification State
  const [notificationTime, setNotificationTime] = useState('21:00');
  const [isNotificationEnabled, setIsNotificationEnabled] = useState(false);

  // Form State
  const [amount, setAmount] = useState('');
  const [type, setType] = useState<TransactionType>('expense');
  const [category, setCategory] = useState(customCategories.expense[0]);
  const [memo, setMemo] = useState('');

  // Update category when dynamic customCategories load or type changes
  useEffect(() => {
    setCategory(customCategories[type][0] || { name: '기타', icon: '✨' });
  }, [type, customCategories]);

  // Settings State
  const [newBudget, setNewBudget] = useState('');
  const [newDailyBudget, setNewDailyBudget] = useState('');
  const [newCategoryBudgets, setNewCategoryBudgets] = useState<Record<string, string>>({});

  // Synchronize settings state when opening the modal
  useEffect(() => {
    if (showSettings && profile) {
      setNewBudget(profile.monthlyBudget?.toString() || '1000000');
      setNewDailyBudget(profile.dailyBudget?.toString() || '0');
      
      const initialCatBudgets: Record<string, string> = {};
      customCategories.expense.forEach(cat => {
        initialCatBudgets[cat.name] = profile.categoryBudgets?.[cat.name]?.toString() || '';
      });
      setNewCategoryBudgets(initialCatBudgets);
    }
  }, [showSettings, profile, customCategories.expense]);

  // 1. Initial Auth Listener
  useEffect(() => {
    testConnection();
    const unsubscribe = onAuthStateChanged(auth, async (u) => {
      setUser(u);
      setIsAuthReady(true);
      if (u) {
        // Sync/Fetch user profile
        const userRef = doc(db, 'users', u.uid);
        try {
          const snap = await getDoc(userRef);
          if (snap.exists()) {
            const data = snap.data() as UserProfile;
            setProfile(data);
            if (data.customCategories) {
              setCustomCategories(data.customCategories);
            }
            if (data.notificationTime) {
              setNotificationTime(data.notificationTime);
            }
            if (data.isNotificationEnabled !== undefined) {
              setIsNotificationEnabled(data.isNotificationEnabled);
            }
          } else {
            const newProfile: UserProfile = {
              uid: u.uid,
              email: u.email || '',
              displayName: u.displayName || '',
              monthlyBudget: 1000000,
              currency: '원',
              customCategories: {
                expense: CATEGORIES.expense,
                income: CATEGORIES.income
              }
            };
            await setDoc(userRef, newProfile);
            setProfile(newProfile);
            setCustomCategories(newProfile.customCategories!);
          }
        } catch (error) {
          handleFirestoreError(error, OperationType.GET, `users/${u.uid}`);
        }
      } else {
        setProfile(null);
        setTransactions([]);
      }
      setLoading(false);
    });
    return unsubscribe;
  }, []);

  // 2. Data Listener
  useEffect(() => {
    if (!user || !isAuthReady) return;

    const q = query(
      collection(db, 'users', user.uid, 'transactions'),
      orderBy('date', 'desc')
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const data = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data()
      })) as Transaction[];
      setTransactions(data);
    }, (error) => {
      handleFirestoreError(error, OperationType.LIST, `users/${user.uid}/transactions`);
    });

    return unsubscribe;
  }, [user, isAuthReady]);

  // 3. AI Analysis trigger
  const runAnalysis = async () => {
    if (!profile) return;
    
    if (transactions.length === 0) {
      setAiAdvice("아직 기록된 내역이 없네요! 첫 지출이나 수입을 기록하면 AI가 똑똑한 분석을 시작할게요. ✨");
      return;
    }

    setAnalyzing(true);
    try {
      const advice = await analyzeSpending(transactions, profile.monthlyBudget || 1000000);
      setAiAdvice(advice);
    } catch (error) {
      console.error("Analysis Error:", error);
      setAiAdvice("분석 중 예상치 못한 오류가 발생했습니다.");
    } finally {
      setAnalyzing(false);
    }
  };

  const checkWeeklyReport = async () => {
    if (!user || !profile || transactions.length < 5) return;
    
    const today = new Date();
    // Sunday is 0
    if (today.getDay() !== 0) return;

    const lastReportDate = profile.lastWeeklyReportDate ? new Date(profile.lastWeeklyReportDate) : null;
    const isSameDay = lastReportDate && 
                      lastReportDate.getDate() === today.getDate() && 
                      lastReportDate.getMonth() === today.getMonth() && 
                      lastReportDate.getFullYear() === today.getFullYear();

    if (isSameDay) return;

    setIsGeneratingWeekly(true);
    try {
      const report = await generateWeeklyReport(transactions);
      if (report) {
        const userRef = doc(db, 'users', user.uid);
        await updateDoc(userRef, {
          weeklyReport: report,
          lastWeeklyReportDate: today.toISOString()
        });
        setProfile(prev => prev ? { ...prev, weeklyReport: report, lastWeeklyReportDate: today.toISOString() } : null);
        setShowWeeklyModal(true);
      }
    } catch (error) {
      console.error("Weekly Report Error:", error);
    } finally {
      setIsGeneratingWeekly(false);
    }
  };

  useEffect(() => {
    if (isAuthReady && user && profile && transactions.length > 0) {
      checkWeeklyReport();
    }
  }, [isAuthReady, user, profile?.uid, transactions.length]);

  useEffect(() => {
    if (profile && !aiAdvice && !analyzing) {
      runAnalysis();
    }
  }, [transactions.length > 0, profile]);

  // Derived Stats
  const totals = useMemo(() => {
    const income = transactions.filter(t => t.type === 'income').reduce((s, t) => s + t.amount, 0);
    const expense = transactions.filter(t => t.type === 'expense').reduce((s, t) => s + t.amount, 0);
    return { income, expense, balance: income - expense };
  }, [transactions]);

  const chartData = useMemo(() => {
    const categories: Record<string, number> = {};
    transactions.filter(t => t.type === 'expense').forEach(t => {
      categories[t.category] = (categories[t.category] || 0) + t.amount;
    });
    return Object.entries(categories).map(([name, value]) => ({ name, value }));
  }, [transactions]);

  const budgetProgress = useMemo(() => {
    const limit = profile?.monthlyBudget || 1000000;
    const spent = totals.expense;
    const percent = Math.min(100, Math.round((spent / limit) * 100));
    const remains = limit - spent;
    
    // Daily recommendation
    const today = new Date().getDate();
    const daysInMonth = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0).getDate();
    const remainingDays = daysInMonth - today + 1;
    const daily = remains > 0 ? Math.floor(remains / remainingDays) : 0;

    return { percent, remains, daily };
  }, [totals.expense, profile]);

  const survivalStats = useMemo(() => {
    const limit = profile?.monthlyBudget || 1000000;
    const spent = totals.expense;
    const hp = Math.max(0, Math.round(((limit - spent) / limit) * 100));
    
    const today = new Date().getDate();
    const daysInMonth = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0).getDate();
    const monthProgress = (today / daysInMonth) * 100;
    
    let rank = '평민';
    let color = 'text-gray-600';
    let emoji = '😐';
    
    const diff = (100 - spent/limit*100) - (100 - monthProgress);
    if (diff > 20) { rank = '황제'; color = 'text-yellow-600'; emoji = '👑'; }
    else if (diff > 5) { rank = '지주'; color = 'text-blue-600'; emoji = '🏰'; }
    else if (diff > -5) { rank = '평민'; color = 'text-green-600'; emoji = '🍚'; }
    else if (diff > -20) { rank = '노숙자'; color = 'text-orange-600'; emoji = '🪵'; }
    else { rank = '거지'; color = 'text-red-600'; emoji = '🦴'; }
    
    return { hp, rank, color, emoji };
  }, [totals.expense, profile?.monthlyBudget]);

  const calendarDays = useMemo(() => {
    const start = startOfMonth(currentMonth);
    const end = endOfMonth(currentMonth);
    const days = eachDayOfInterval({ start, end });
    const firstDayIdx = getDay(start); // 0 (Sun) to 6 (Sat)
    const padding = Array(firstDayIdx).fill(null);
    return [...padding, ...days];
  }, [currentMonth]);

  const dailyExpenses = useMemo(() => {
    const expenses: Record<string, number> = {};
    transactions
      .filter(t => t.type === 'expense')
      .forEach(t => {
        const dateKey = format(new Date(t.date), 'yyyy-MM-dd');
        expenses[dateKey] = (expenses[dateKey] || 0) + t.amount;
      });
    return expenses;
  }, [transactions]);

  const selectedDateTransactions = useMemo(() => {
    if (!selectedDate) return [];
    return transactions.filter(t => isSameDay(new Date(t.date), selectedDate))
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  }, [transactions, selectedDate]);

  const noSpendStats = useMemo(() => {
    const today = new Date();
    const currentMonth = today.getMonth();
    const currentYear = today.getFullYear();
    
    const spentDays = new Set();
    transactions
      .filter(t => {
        const d = new Date(t.date);
        return d.getMonth() === currentMonth && d.getFullYear() === currentYear && t.type === 'expense';
      })
      .forEach(t => spentDays.add(new Date(t.date).getDate()));
    
    let count = 0;
    for (let i = 1; i <= today.getDate(); i++) {
        if (!spentDays.has(i)) count++;
    }
    return { count, totalDays: today.getDate() };
  }, [transactions]);

  const fixedExpenses = useMemo(() => {
    return transactions.filter(t => t.isRecurring && t.type === 'expense');
  }, [transactions]);

  const categorySpending = useMemo(() => {
    const spent: Record<string, number> = {};
    transactions.filter(t => t.type === 'expense').forEach(t => {
      spent[t.category] = (spent[t.category] || 0) + t.amount;
    });
    return spent;
  }, [transactions]);

  // Handlers
  const handleAddCategory = async (catType: TransactionType, name: string, icon: string) => {
    if (!user || !name) return;
    const newCats = { ...customCategories };
    if (newCats[catType].some(c => c.name === name)) return;
    
    newCats[catType] = [...newCats[catType], { name, icon }];
    
    try {
      const userRef = doc(db, 'users', user.uid);
      await updateDoc(userRef, { customCategories: newCats });
      setCustomCategories(newCats);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `users/${user.uid}`);
    }
  };

  const handleDeleteCategory = async (catType: TransactionType, name: string) => {
    if (!user || customCategories[catType].length <= 1) return;
    const newCats = { ...customCategories };
    newCats[catType] = newCats[catType].filter(c => c.name !== name);
    
    try {
      const userRef = doc(db, 'users', user.uid);
      await updateDoc(userRef, { customCategories: newCats });
      setCustomCategories(newCats);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `users/${user.uid}`);
    }
  };

  const handleLogin = async () => {
    try {
      setLoading(true);
      await signInWithPopup(auth, googleProvider);
    } catch (error) {
      console.error("Login Error:", error);
    } finally {
      setLoading(false);
    }
  };

  const handleLogout = () => signOut(auth);

  const handleUpdateNotifications = async (time: string, enabled: boolean) => {
    if (!user) return;
    try {
      const userRef = doc(db, 'users', user.uid);
      await updateDoc(userRef, {
        notificationTime: time,
        isNotificationEnabled: enabled
      });
      setNotificationTime(time);
      setIsNotificationEnabled(enabled);
      
      if (enabled) {
        // In a real app, this would request browser notification permission
        // if (Notification.permission !== 'granted') {
        //   Notification.requestPermission();
        // }
        console.log(`Notifications set for ${time}`);
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `users/${user.uid}`);
    }
  };

  const handleUpdateBudget = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;

    try {
      const catBudgetsDict: Record<string, number> = {};
      Object.entries(newCategoryBudgets).forEach(([cat, val]) => {
        if (val && !isNaN(parseInt(val))) {
          catBudgetsDict[cat] = parseInt(val);
        }
      });

      const userRef = doc(db, 'users', user.uid);
      const updates = {
        monthlyBudget: parseInt(newBudget) || 1000000,
        dailyBudget: parseInt(newDailyBudget) || 0,
        categoryBudgets: catBudgetsDict
      };
      
      await updateDoc(userRef, updates);
      setProfile(prev => prev ? { ...prev, ...updates } : null);
      setShowSettings(false);
      // Trigger re-analysis
      runAnalysis();
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `users/${user.uid}`);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !amount) return;

    const newTransaction: Transaction = {
      uid: user.uid,
      type,
      category: category.name,
      amount: parseInt(amount),
      memo,
      date: new Date().toISOString(),
      icon: category.icon,
      isRecurring
    };

    try {
      await addDoc(collection(db, 'users', user.uid, 'transactions'), newTransaction);
      setAmount('');
      setMemo('');
      setIsRecurring(false);
      setShowAddForm(false);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `users/${user.uid}/transactions`);
    }
  };

  const deleteTransaction = async (id: string) => {
    if (!user || !window.confirm('이 내역을 삭제할까요?')) return;
    try {
      await deleteDoc(doc(db, 'users', user.uid, 'transactions', id));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `users/${user.uid}/transactions/${id}`);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-blue-50">
        <Loader2 className="w-12 h-12 text-blue-600 animate-spin" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center p-6 bg-gradient-to-br from-blue-600 to-indigo-800 text-white">
        <motion.div 
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="text-center"
        >
          <div className="bg-white/10 p-4 rounded-full w-24 h-24 flex items-center justify-center mx-auto mb-8 backdrop-blur-md">
            <Wallet className="w-12 h-12" />
          </div>
          <h1 className="text-4xl font-bold mb-4 tracking-tight">AI 스마트 가계부</h1>
          <p className="text-blue-100 mb-12 max-w-xs mx-auto leading-relaxed opacity-80">
            당신의 지출을 분석하고 더 현명한 소비를 돕는 똑똑한 금융 파트너
          </p>
          <button 
            onClick={handleLogin}
            className="group bg-white text-slate-900 font-bold px-8 py-4 rounded-2xl shadow-2xl hover:bg-slate-50 transition-all active:scale-95 flex items-center gap-4 mx-auto border border-white/20"
          >
            <div className="w-6 h-6 flex items-center justify-center">
              <svg viewBox="0 0 24 24" className="w-full h-full">
                <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4"/>
                <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/>
                <path d="M5.84 14.1c-.22-.66-.35-1.36-.35-2.1s.13-1.44.35-2.1V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l3.66-2.84z" fill="#FBBC05"/>
                <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" fill="#EA4335"/>
              </svg>
            </div>
            <span>Continue with Google</span>
          </button>
        </motion.div>
      </div>
    );
  }

  return (
    <ErrorBoundary>
      <div className="min-h-screen bg-[#FBFBFE] font-sans text-slate-900 flex flex-col">
        
        {/* Header / Mobile Nav Toggle */}
        <header className="h-20 bg-white/70 backdrop-blur-xl sticky top-0 z-40 border-b border-slate-100 px-6 flex items-center justify-between">
          <div className="flex items-center gap-4">
            <button 
              onClick={() => setShowSidebar(true)}
              className="p-2.5 rounded-xl hover:bg-slate-100 transition-colors text-slate-500"
            >
              <Menu size={22} />
            </button>
            <div className="flex items-center gap-2">
              <div className="w-10 h-10 bg-brand-600 rounded-xl flex items-center justify-center text-white shadow-lg shadow-blue-200">
                <Sparkles size={18} />
              </div>
              <span className="font-display font-black text-2xl tracking-tighter text-slate-900">LedgerAI</span>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <button className="p-2.5 rounded-xl text-[#9CA3AF] hover:text-[#4B5563] transition-colors">
              <Bell size={20} />
            </button>
            <div 
              onClick={() => setShowSettings(true)}
              className="w-10 h-10 rounded-full border-2 border-white ring-1 ring-[#F3F4F6] overflow-hidden cursor-pointer hover:ring-blue-200 transition-all"
            >
              <img src={user.photoURL || ''} alt="" referrerPolicy="no-referrer" />
            </div>
          </div>
        </header>

        {/* Floating Sidebar (Drawer) */}
        <AnimatePresence>
          {showSidebar && (
            <>
              <motion.div 
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setShowSidebar(false)}
                className="fixed inset-0 bg-[#111827]/40 backdrop-blur-sm z-[60]"
              />
              <motion.aside 
                initial={{ x: '-100%' }}
                animate={{ x: 0 }}
                exit={{ x: '-100%' }}
                transition={{ type: 'spring', damping: 25, stiffness: 200 }}
                className="fixed left-0 top-0 bottom-0 w-80 bg-white z-[70] p-8 flex flex-col shadow-2xl"
              >
                <div className="flex items-center justify-between mb-12">
                  <div className="flex items-center gap-2">
                    <Sparkles size={24} className="text-[#2563EB]" />
                    <span className="font-black text-2xl tracking-tighter">메뉴</span>
                  </div>
                  <button onClick={() => setShowSidebar(false)} className="p-2 rounded-full hover:bg-neutral-100">
                    <X size={20} />
                  </button>
                </div>

                <nav className="flex flex-col gap-4 flex-1">
                  <button className="flex items-center gap-4 px-5 py-4 rounded-2xl bg-blue-50 text-[#2563EB] font-bold text-sm text-left">
                    <PieChartIcon size={20} />
                    대시보드 홈
                  </button>
                  <button 
                    onClick={() => { setShowSettings(true); setShowSidebar(false); }}
                    className="flex items-center gap-4 px-5 py-4 rounded-2xl text-[#4B5563] font-semibold text-sm text-left hover:bg-[#F9FAFB] transition-colors"
                  >
                    <Settings size={20} />
                    환경 설정 및 예산
                  </button>

                  <div className="my-4 border-t border-[#F3F4F6]" />
                  
                  <div className="px-5 py-6 bg-[#F9FAFB] rounded-[32px] space-y-6">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <div className={cn(
                          "w-10 h-10 rounded-xl flex items-center justify-center transition-colors",
                          isNotificationEnabled ? "bg-blue-600 text-white" : "bg-white text-[#9CA3AF]"
                        )}>
                          <Clock size={20} />
                        </div>
                        <div>
                          <p className="text-sm font-bold text-[#111827]">알림 설정</p>
                          <p className="text-[10px] text-[#9CA3AF] font-bold uppercase tracking-tight">Record Reminder</p>
                        </div>
                      </div>
                      <button 
                        onClick={() => handleUpdateNotifications(notificationTime, !isNotificationEnabled)}
                        className={cn(
                          "w-12 h-6 rounded-full relative transition-colors duration-300",
                          isNotificationEnabled ? "bg-blue-600" : "bg-neutral-200"
                        )}
                      >
                        <motion.div 
                          animate={{ x: isNotificationEnabled ? 24 : 4 }}
                          className="absolute top-1 left-0 w-4 h-4 bg-white rounded-full shadow-sm" 
                        />
                      </button>
                    </div>

                    <div className="space-y-3">
                      <p className="text-[10px] font-black text-[#9CA3AF] uppercase ml-1">알림 받을 시간</p>
                      <input 
                        type="time" 
                        value={notificationTime}
                        onChange={(e) => handleUpdateNotifications(e.target.value, isNotificationEnabled)}
                        className="w-full bg-white border border-[#F3F4F6] py-3 px-4 rounded-xl text-sm font-bold focus:ring-2 focus:ring-blue-100 outline-none"
                      />
                      <p className="px-1 text-[10px] text-[#9CA3AF] font-medium leading-relaxed">
                        설정하신 시간에 가계부 작성을 위한 알림을 보내드려요.
                      </p>
                    </div>
                  </div>

                  <div className="my-4 border-t border-[#F3F4F6]" />
                  {profile?.weeklyReport && (
                    <button 
                      onClick={() => { setShowWeeklyModal(true); setShowSidebar(false); }}
                      className="flex items-center gap-4 px-5 py-4 rounded-2xl text-[#2563EB] font-bold text-sm text-left hover:bg-blue-50 transition-colors mb-2"
                    >
                      <CalendarCheck2 size={20} />
                      주간 리포트 보기
                    </button>
                  )}
                  <button 
                    onClick={handleLogout}
                    className="flex items-center gap-4 px-5 py-4 rounded-2xl text-[#EF4444] font-semibold text-sm text-left hover:bg-red-50 transition-colors mt-auto"
                  >
                    <LogOut size={20} />
                    로그아웃
                  </button>
                </nav>

                <div className="mt-8 p-5 bg-[#F9FAFB] rounded-[24px] flex items-center gap-4">
                  <img src={user.photoURL || ''} className="w-11 h-11 rounded-full border border-white" alt="" referrerPolicy="no-referrer" />
                  <div className="overflow-hidden">
                    <p className="text-sm font-bold truncate">{user.displayName}</p>
                    <p className="text-[11px] text-[#9CA3AF] truncate">{user.email}</p>
                  </div>
                </div>
              </motion.aside>
            </>
          )}
        </AnimatePresence>

        {/* Main Content Area */}
        <main className="flex-1 max-w-7xl mx-auto w-full p-6 md:p-10 space-y-12 overflow-y-auto custom-scrollbar">
          
          {/* Hero Financial Card */}
          <section className="grid grid-cols-1 lg:grid-cols-12 gap-8">
            <div className="lg:col-span-8 space-y-8">
              <div className="bg-white p-12 rounded-4xl border border-slate-100 relative group overflow-hidden shadow-[0_20px_50px_rgba(0,0,0,0.04)]">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-10 relative z-10">
                  <div className="space-y-4">
                    <div className="flex items-center gap-3">
                      <p className="text-[10px] font-black text-slate-400 uppercase tracking-[0.25em]">Net Worth</p>
                      <div className={cn("px-4 py-1.5 rounded-full text-[10px] font-black uppercase tracking-tight flex items-center gap-2 shadow-sm", survivalStats.color, "bg-white border border-slate-100")}>
                        <span className="text-base">{survivalStats.emoji}</span>
                        Grade: {survivalStats.rank}
                      </div>
                    </div>
                    <h2 className="text-6xl font-display font-black tracking-tighter text-slate-900 leading-none">
                      {(totals.balance).toLocaleString()}<span className="text-3xl ml-1.5 text-slate-300 font-normal">원</span>
                    </h2>
                    <div className="flex items-center gap-8 pt-4">
                      <div className="flex items-center gap-2.5">
                        <div className="w-2.5 h-2.5 rounded-full bg-emerald-500 shadow-sm shadow-emerald-200" />
                        <span className="text-xs font-bold text-slate-500">+{totals.income.toLocaleString()}원</span>
                      </div>
                      <div className="flex items-center gap-2.5">
                        <div className="w-2.5 h-2.5 rounded-full bg-rose-500 shadow-sm shadow-rose-200" />
                        <span className="text-xs font-bold text-slate-500">-{totals.expense.toLocaleString()}원</span>
                      </div>
                    </div>
                  </div>
                  
                  <div className="w-full md:w-64 space-y-5">
                    <div className="flex justify-between items-end">
                      <div className="flex items-center gap-2">
                        <Heart className="text-rose-500 fill-current" size={16} />
                        <span className="text-[10px] font-black text-rose-500 uppercase tracking-widest leading-none">Survivor HP</span>
                      </div>
                      <span className="text-2xl font-display font-black text-slate-900">{survivalStats.hp}%</span>
                    </div>
                    <div className="h-5 bg-slate-50 rounded-full overflow-hidden p-1 border border-slate-100">
                      <motion.div 
                        initial={{ width: 0 }}
                        animate={{ width: `${survivalStats.hp}%` }}
                        className={cn(
                          "h-full rounded-full transition-all duration-1000 shadow-sm",
                          survivalStats.hp > 50 ? "bg-emerald-500" : survivalStats.hp > 20 ? "bg-amber-400" : "bg-rose-500"
                        )}
                      />
                    </div>
                    <p className="text-[11px] text-slate-400 font-bold text-center leading-relaxed px-2">
                      {survivalStats.hp <= 0 ? "⚠️ Game Over! Emergency funds needed." : "Remaining budget health points."}
                    </p>
                  </div>
                </div>
                {/* Decorative background element */}
                <div className="absolute -top-24 -right-24 w-80 h-80 bg-blue-50/50 rounded-full blur-3xl -z-10 group-hover:bg-blue-100/50 transition-colors duration-700" />
              </div>

              {/* Insights Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
                <div className="bg-emerald-50/40 p-8 rounded-4xl border border-emerald-100/50 backdrop-blur-sm group hover:bg-emerald-50 transition-colors">
                  <p className="text-[10px] font-black text-emerald-600 uppercase tracking-widest mb-3">Daily Allowance</p>
                  <p className="text-4xl font-display font-black text-emerald-900 tracking-tighter">
                    {budgetProgress.daily.toLocaleString()}원
                  </p>
                  <p className="text-xs text-emerald-600/70 mt-4 font-semibold leading-relaxed">Daily limit for financial target</p>
                </div>
                <div className="bg-violet-50/40 p-8 rounded-4xl border border-violet-100/50 backdrop-blur-sm group hover:bg-violet-50 transition-colors">
                  <p className="text-[10px] font-black text-violet-600 uppercase tracking-widest mb-3">Remaining Days</p>
                  <p className="text-4xl font-display font-black text-violet-900 tracking-tighter">
                    {(() => {
                      const today = new Date().getDate();
                      const daysInMonth = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0).getDate();
                      return daysInMonth - today + 1;
                    })()}일
                  </p>
                  <p className="text-xs text-violet-600/70 mt-4 font-semibold leading-relaxed">Days until next month</p>
                </div>
                <div className="bg-orange-50/40 p-8 rounded-4xl border border-orange-100/50 backdrop-blur-sm group hover:bg-orange-50 transition-colors">
                  <p className="text-[10px] font-black text-orange-600 uppercase tracking-widest mb-3">No-Spend Days</p>
                  <p className="text-4xl font-display font-black text-orange-900 tracking-tighter">
                    {noSpendStats.count}일
                  </p>
                  <p className="text-xs text-orange-600/70 mt-4 font-semibold leading-relaxed">Success in saving challenge</p>
                </div>
                <div className="bg-blue-50/40 p-8 rounded-4xl border border-blue-100/50 backdrop-blur-sm group hover:bg-blue-50 transition-colors">
                  <p className="text-[10px] font-black text-blue-600 uppercase tracking-widest mb-3">Fixed Expenses</p>
                  <p className="text-4xl font-display font-black text-blue-900 tracking-tighter">
                    {fixedExpenses.reduce((s, t) => s + t.amount, 0).toLocaleString()}원
                  </p>
                  <p className="text-xs text-blue-600/70 mt-4 font-semibold leading-relaxed">Recurring monthly commitments</p>
                </div>
              </div>

              {/* Subscriptions & Category Limits */}
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-8">
                <div className="bg-white p-12 rounded-4xl border border-slate-100 shadow-sm relative group">
                  <div className="flex items-center justify-between mb-10">
                    <div>
                      <h3 className="text-2xl font-display font-black text-slate-900 tracking-tight">구독 및 고정 지출</h3>
                      <p className="text-[10px] text-slate-400 font-bold uppercase tracking-[0.2em] mt-1.5">Subscription Manager</p>
                    </div>
                    <div className="w-12 h-12 bg-blue-50 text-blue-500 rounded-2xl flex items-center justify-center">
                      <Repeat size={24} />
                    </div>
                  </div>
                  <div className="space-y-4">
                    {fixedExpenses.length > 0 ? fixedExpenses.map(expense => (
                      <div key={expense.id} className="flex items-center justify-between p-5 bg-slate-50/50 rounded-2xl border border-transparent hover:border-slate-100 hover:bg-white transition-all">
                        <div className="flex items-center gap-4">
                          <span className="text-2xl w-12 h-12 bg-white rounded-xl shadow-sm flex items-center justify-center border border-slate-50">{expense.icon}</span>
                          <div>
                            <p className="text-sm font-bold text-slate-900">{expense.category}</p>
                            <p className="text-[10px] text-slate-400 font-bold tracking-tight">{expense.memo || '고정 지출'}</p>
                          </div>
                        </div>
                        <p className="text-sm font-black text-slate-900">{expense.amount.toLocaleString()}원</p>
                      </div>
                    )) : (
                      <p className="text-center py-10 text-sm text-slate-300 font-medium italic">아직 등록된 고정 지출이 없습니다.</p>
                    )}
                  </div>
                </div>

                <div className="bg-white p-12 rounded-4xl border border-slate-100 shadow-sm">
                  <div className="flex items-center justify-between mb-10">
                    <div>
                      <h3 className="text-2xl font-display font-black text-slate-900 tracking-tight">카테고리별 한도 알림</h3>
                      <p className="text-[10px] text-slate-400 font-bold uppercase tracking-[0.2em] mt-1.5">Category Limits</p>
                    </div>
                    <div className="w-12 h-12 bg-rose-50 text-rose-500 rounded-2xl flex items-center justify-center">
                      <TrendingUp size={24} />
                    </div>
                  </div>
                  <div className="space-y-8">
                    {Object.entries(profile?.categoryBudgets || {}).map(([cat, limit]) => {
                      const spent = categorySpending[cat] || 0;
                      const ratio = Math.min(100, Math.round((spent / limit) * 100));
                      return (
                        <div key={cat} className="space-y-3">
                          <div className="flex justify-between items-end px-1">
                            <span className="text-sm font-bold text-slate-600">{cat}</span>
                            <span className={cn("text-[11px] font-black tracking-tight", ratio > 90 ? "text-rose-500" : "text-slate-900")}>
                              {spent.toLocaleString()} / {limit.toLocaleString()}원 ({ratio}%)
                            </span>
                          </div>
                          <div className="h-2.5 bg-slate-50 rounded-full overflow-hidden p-0.5 border border-slate-100">
                            <motion.div 
                              initial={{ width: 0 }}
                              animate={{ width: `${ratio}%` }}
                              className={cn("h-full rounded-full transition-all duration-700", ratio > 90 ? "bg-rose-500" : ratio > 70 ? "bg-amber-400" : "bg-brand-500")}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>

            {/* Quick Actions Panel */}
            <div className="lg:col-span-4 flex flex-col gap-6">
              <div className="bg-white p-10 rounded-4xl border border-slate-100 shadow-[0_24px_48px_-12px_rgba(0,0,0,0.03)] flex-1">
                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-10 text-center">Quick Entry</p>
                
                <div className="flex p-1.5 bg-slate-100 rounded-2xl mb-10">
                  <button 
                    onClick={() => setType('expense')}
                    className={cn("flex-1 py-3.5 rounded-xl text-xs font-black transition-all", type === 'expense' ? "bg-white shadow-sm text-rose-500" : "text-slate-500")}
                  >EXPENSE</button>
                  <button 
                    onClick={() => setType('income')}
                    className={cn("flex-1 py-3.5 rounded-xl text-xs font-black transition-all", type === 'income' ? "bg-white shadow-sm text-emerald-500" : "text-slate-500")}
                  >INCOME</button>
                </div>

                  <form onSubmit={handleSubmit} className="space-y-8">
                    <div className="space-y-3">
                      <label className="text-[10px] font-black text-slate-400 uppercase ml-1">Category</label>
                      <div className="relative">
                        <select 
                          value={category.name}
                          onChange={(e) => setCategory(customCategories[type].find(c => c.name === e.target.value) || customCategories[type][0])}
                          className="w-full bg-slate-50 border border-transparent py-4.5 px-6 rounded-2xl text-sm font-bold appearance-none transition-all focus:bg-white focus:ring-4 focus:ring-blue-50 outline-none border-slate-100"
                        >
                          {customCategories[type].map(c => <option key={c.name} value={c.name}>{c.icon} {c.name}</option>)}
                        </select>
                        <div className="absolute right-6 top-1/2 -translate-y-1/2 pointer-events-none text-slate-300">
                          <ChevronRight size={16} className="rotate-90" />
                        </div>
                      </div>
                    </div>

                    <div className="space-y-3">
                      <label className="text-[10px] font-black text-slate-400 uppercase ml-1">Amount</label>
                      <div className="relative group">
                        <span className="absolute left-6 top-1/2 -translate-y-1/2 text-2xl font-black text-slate-200 group-focus-within:text-brand-500 transition-colors">₩</span>
                        <input 
                          type="number" 
                          placeholder="0" 
                          value={amount}
                          onChange={(e) => setAmount(e.target.value)}
                          className="w-full bg-slate-50 border border-transparent py-6 pl-14 pr-6 rounded-2xl text-3xl font-display font-black text-slate-900 transition-all focus:bg-white focus:ring-4 focus:ring-blue-50 outline-none border-slate-100 placeholder:text-slate-200"
                        />
                      </div>
                    </div>

                    <div className="space-y-3">
                      <label className="text-[10px] font-black text-slate-400 uppercase ml-1">Memo</label>
                      <input 
                        type="text" 
                        value={memo}
                        onChange={(e) => setMemo(e.target.value)}
                        placeholder="What was this for?"
                        className="w-full bg-slate-50 border border-transparent py-4.5 px-6 rounded-2xl text-sm font-bold focus:bg-white focus:ring-4 focus:ring-blue-50 outline-none border-slate-100 placeholder:text-slate-200"
                      />
                    </div>

                    <div className="flex items-center justify-between px-1 py-1">
                      <div className="flex items-center gap-2">
                        <Repeat size={14} className="text-slate-400" />
                        <span className="text-[10px] font-black text-slate-400 uppercase tracking-tight">Recurring Expense</span>
                      </div>
                      <button 
                        type="button"
                        onClick={() => setIsRecurring(!isRecurring)}
                        className={cn(
                          "w-11 h-6 rounded-full relative transition-colors duration-300",
                          isRecurring ? "bg-brand-600 shadow-lg shadow-blue-200" : "bg-slate-200"
                        )}
                      >
                        <motion.div 
                          animate={{ x: isRecurring ? 22 : 2 }}
                          className="absolute top-1 left-1 w-4 h-4 bg-white rounded-full shadow-sm" 
                        />
                      </button>
                    </div>

                    <button type="submit" disabled={!amount} className="w-full bg-slate-900 text-white font-black py-6 rounded-2xl shadow-xl shadow-slate-200 hover:shadow-brand-200 hover:bg-brand-600 transition-all active:scale-[0.98] disabled:opacity-50 disabled:shadow-none translate-y-2 group">
                      <div className="flex items-center justify-center gap-3">
                        <PlusCircle size={20} className="group-hover:rotate-90 transition-transform duration-500" />
                        RECORD TRANSACTION
                      </div>
                    </button>
                  </form>
              </div>
            </div>
          </section>

          {/* Calendar Explorer Section */}
          <section className="space-y-6">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 bg-white rounded-2xl flex items-center justify-center text-brand-600 border border-slate-100 shadow-sm transition-transform hover:rotate-12">
                  <CalendarIcon size={24} />
                </div>
                <div>
                  <h3 className="text-3xl font-display font-black text-slate-900 tracking-tight">Calendar Explorer</h3>
                  <p className="text-[10px] font-black text-slate-400 uppercase tracking-[0.25em] mt-1.5">Daily Spending Map</p>
                </div>
              </div>
              <div className="flex items-center gap-4 bg-white p-2.5 rounded-2xl border border-slate-100 shadow-sm leading-none">
                <button 
                  onClick={() => setCurrentMonth(subMonths(currentMonth, 1))}
                  className="p-3 hover:bg-slate-50 rounded-xl transition-colors text-slate-300 hover:text-slate-900"
                >
                  <ChevronLeft size={20}/>
                </button>
                <div className="px-6 text-sm font-black text-slate-900 min-w-[140px] text-center border-x border-slate-100 uppercase tracking-tighter">
                  {format(currentMonth, 'MMMM yyyy')}
                </div>
                <button 
                  onClick={() => setCurrentMonth(addMonths(currentMonth, 1))}
                  className="p-3 hover:bg-slate-50 rounded-xl transition-colors text-slate-300 hover:text-slate-900"
                >
                  <ChevronRight size={20}/>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-12 gap-8">
              {/* Calendar Grid */}
              <div className="xl:col-span-8 bg-white p-12 rounded-5xl border border-slate-100 shadow-sm relative overflow-hidden group">
                <div className="grid grid-cols-7 mb-8">
                  {['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'].map((day, i) => (
                    <div key={day} className={cn(
                      "text-center text-[10px] font-black tracking-[0.2em] py-2",
                      i === 0 ? "text-rose-400" : i === 6 ? "text-blue-400" : "text-slate-400"
                    )}>{day}</div>
                  ))}
                </div>
                <div className="grid grid-cols-7 gap-4">
                  {calendarDays.map((day, idx) => {
                    if (!day) return <div key={`empty-${idx}`} />;
                    
                    const dateKey = format(day, 'yyyy-MM-dd');
                    const expense = dailyExpenses[dateKey] || 0;
                    const isSelected = selectedDate && isSameDay(day, selectedDate);
                    const isToday = isSameDay(day, new Date());
                    
                    return (
                      <motion.button
                        key={dateKey}
                        whileHover={{ scale: 1.05 }}
                        whileTap={{ scale: 0.95 }}
                        onClick={() => setSelectedDate(day)}
                        className={cn(
                          "aspect-square rounded-[2.5rem] p-4 flex flex-col justify-between transition-all relative border-2",
                          isSelected 
                            ? "bg-slate-900 border-slate-900 text-white shadow-2xl shadow-slate-200" 
                            : "bg-slate-50/50 border-transparent hover:bg-white hover:border-slate-100 text-slate-900"
                        )}
                      >
                        <span className={cn(
                          "text-[14px] font-black",
                          isSelected ? "text-white" : isToday ? "text-brand-600" : ""
                        )}>
                          {format(day, 'd')}
                        </span>
                        {expense > 0 && (
                          <div className={cn(
                            "text-[10px] font-black tracking-tighter text-right leading-none",
                            isSelected ? "text-blue-300" : "text-rose-500"
                          )}>
                            {expense >= 10000 ? `${Math.floor(expense/1000)}k` : expense.toLocaleString()}
                          </div>
                        )}
                        {expense === 0 && !isSelected && (
                          <div className="absolute top-4 right-4 w-1.5 h-1.5 rounded-full bg-emerald-400 shadow-sm shadow-emerald-100" />
                        )}
                      </motion.button>
                    );
                  })}
                </div>
                <div className="absolute -bottom-24 -left-24 w-80 h-80 bg-slate-50/50 rounded-full blur-3xl -z-10" />
              </div>

              {/* Day Details */}
              <div className="xl:col-span-4 bg-white p-12 rounded-5xl border border-slate-100 shadow-sm flex flex-col min-h-[500px]">
                <div className="mb-10">
                  <h4 className="text-2xl font-display font-black text-slate-900 tracking-tight">
                    {selectedDate ? format(selectedDate, 'MMM do, EEEE') : 'Select a date'}
                  </h4>
                  <p className="text-[10px] font-black text-slate-400 uppercase tracking-[0.2em] mt-1.5">Daily Log</p>
                </div>

                <div className="flex-1 space-y-4">
                  {selectedDateTransactions.length > 0 ? (
                    selectedDateTransactions.map(t => (
                      <div key={t.id} className="flex items-center justify-between p-4 bg-[#F9FAFB] rounded-2xl border border-[#F3F4F6] group">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 bg-white rounded-xl shadow-sm flex items-center justify-center text-xl">
                            {t.icon || '✨'}
                          </div>
                          <div>
                            <p className="text-sm font-bold text-[#111827]">{t.category}</p>
                            <p className="text-[10px] text-[#9CA3AF] font-bold">{t.memo || '일반 지출'}</p>
                          </div>
                        </div>
                        <div className="text-right">
                          <p className={cn(
                            "text-sm font-black",
                            t.type === 'expense' ? "text-[#EF4444]" : "text-[#10B981]"
                          )}>
                            {t.type === 'expense' ? '-' : '+'}{t.amount.toLocaleString()}원
                          </p>
                          <p className="text-[10px] text-[#9CA3AF] font-bold">
                            {format(new Date(t.date), 'HH:mm')}
                          </p>
                        </div>
                      </div>
                    ))
                  ) : (
                    <div className="flex flex-col items-center justify-center h-full gap-4 py-12">
                      <div className="w-16 h-16 bg-green-50 text-green-500 rounded-full flex items-center justify-center">
                        <Zap size={32} />
                      </div>
                      <div className="text-center">
                        <p className="text-sm font-black text-[#111827]">이날은 지출이 없습니다!</p>
                        <p className="text-xs font-bold text-green-500 mt-1">자린고비 인증 완료 👊</p>
                      </div>
                    </div>
                  )}
                </div>

                {selectedDateTransactions.length > 0 && (
                  <div className="pt-6 mt-6 border-t border-[#F3F4F6]">
                    <div className="flex justify-between items-center px-2">
                       <span className="text-xs font-black text-[#9CA3AF] uppercase">Day Total</span>
                       <span className="text-lg font-black text-[#EF4444]">
                         -{selectedDateTransactions.filter(t => t.type === 'expense').reduce((s, t) => s + t.amount, 0).toLocaleString()}원
                       </span>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* Transactions List */}
          <section className="space-y-8">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-slate-900 rounded-xl flex items-center justify-center text-white">
                  <Clock size={20} />
                </div>
                <h3 className="text-3xl font-display font-black text-slate-900 tracking-tight">Recent Activity</h3>
              </div>
              <button className="px-5 py-2.5 rounded-2xl bg-white border border-slate-100 text-[10px] font-black text-slate-400 hover:text-slate-900 transition-colors uppercase tracking-widest leading-none">View All</button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              <AnimatePresence mode='popLayout'>
                {transactions.slice(0, 6).map((t) => (
                  <motion.div 
                    layout
                    key={t.id}
                    initial={{ opacity: 0, scale: 0.95 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.9 }}
                    className="p-8 bg-white rounded-4xl border border-slate-100 flex flex-col justify-between h-56 relative group hover:shadow-2xl hover:shadow-slate-200/50 transition-all duration-500"
                  >
                    <div className="flex justify-between items-start">
                      <div className="w-16 h-16 bg-slate-50 rounded-2xl flex items-center justify-center text-3xl shadow-inner group-hover:bg-brand-50 transition-colors border border-transparent group-hover:border-brand-100">
                        {t.icon || '✨'}
                      </div>
                      <div className="text-right">
                        <p className={cn(
                          "text-2xl font-display font-black mb-1",
                          t.type === 'expense' ? "text-rose-500" : "text-emerald-500"
                        )}>
                          {t.type === 'expense' ? '-' : '+'}{t.amount.toLocaleString()}<span className="text-xs ml-1 font-normal text-slate-300">원</span>
                        </p>
                        <p className="text-[10px] text-slate-400 font-bold uppercase tracking-widest">
                          {format(new Date(t.date), 'MMM dd · HH:mm')}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-end justify-between pt-4">
                      <div className="flex-1 overflow-hidden pr-4">
                        <p className="text-lg font-display font-black text-slate-900 tracking-tight truncate">{t.category}</p>
                        {t.memo && <p className="text-[11px] text-slate-400 truncate font-bold mt-1 uppercase tracking-tighter">{t.memo}</p>}
                      </div>
                      <button 
                        onClick={() => deleteTransaction(t.id!)}
                        className="p-3 bg-rose-50 text-rose-500 rounded-xl hover:bg-rose-100 transition-all opacity-0 group-hover:opacity-100 translate-y-2 group-hover:translate-y-0"
                      >
                        <Trash2 size={18} />
                      </button>
                    </div>
                  </motion.div>
                ))}
              </AnimatePresence>
            </div>
            
            {transactions.length === 0 && (
              <div className="py-24 text-center bg-white border-2 border-dashed border-[#F3F4F6] rounded-[42px] flex flex-col items-center gap-4">
                <div className="w-16 h-16 bg-[#F9FAFB] rounded-full flex items-center justify-center text-[#D1D5DB]">
                  <PieChartIcon size={32} />
                </div>
                <p className="text-[#9CA3AF] text-sm font-bold italic tracking-tight">아직 입력된 금융 거래가 없습니다.</p>
              </div>
            )}
          </section>

          {/* AI Spending Insights */}
          <section className="bg-white p-12 rounded-5xl border border-slate-100 shadow-2xl shadow-slate-200/50 relative overflow-hidden group">
            <div className="relative z-10 flex flex-col lg:flex-row items-start lg:items-center gap-12">
              <motion.div 
                whileHover={{ scale: 1.1, rotate: 10 }}
                className="w-28 h-28 bg-brand-50 rounded-[2.5rem] flex items-center justify-center text-6xl shadow-xl shadow-brand-100/50 border-4 border-white"
              >
                🤖
              </motion.div>
              <div className="flex-1 space-y-6">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
                  <div>
                    <h4 className="text-3xl font-display font-black text-slate-900 tracking-tight italic">AI Smart Insights</h4>
                    <p className="text-[10px] font-black text-brand-500 uppercase tracking-[0.25em] mt-2">Analysis powered by Gemini Flash</p>
                  </div>
                  {!analyzing && (
                    <button 
                      onClick={runAnalysis}
                      className="px-8 py-4 bg-brand-600 hover:bg-brand-700 text-white rounded-2xl text-[11px] font-black uppercase tracking-widest transition-all flex items-center gap-3 shadow-lg shadow-brand-100 active:scale-95"
                    >
                      <Sparkles size={16} />
                      Refresh Analysis
                    </button>
                  )}
                </div>
                
                <div className="text-slate-600 text-lg leading-relaxed font-medium">
                  {analyzing ? (
                    <div className="flex flex-col gap-4">
                      <div className="h-5 bg-slate-50 rounded-full w-full animate-pulse" />
                      <div className="h-5 bg-slate-50 rounded-full w-4/5 animate-pulse" />
                      <div className="h-5 bg-slate-50 rounded-full w-2/3 animate-pulse" />
                    </div>
                  ) : (
                    <div className="whitespace-pre-line bg-slate-50/50 p-10 rounded-[3rem] border border-slate-100 italic relative">
                      <span className="absolute -top-6 -left-2 text-8xl text-slate-100 font-serif leading-none select-none">“</span>
                      <p className="relative z-10 leading-loose">
                        {aiAdvice || "Press analyze to generate your personalized financial guide using intelligence."}
                      </p>
                    </div>
                  )}
                </div>
              </div>
            </div>
            {/* Background blur decoration */}
            <div className="absolute top-0 right-0 w-96 h-96 bg-brand-50 rounded-full filter blur-[128px] -z-10 opacity-40 group-hover:opacity-60 transition-opacity" />
          </section>

          <footer className="text-center py-10 opacity-20 hover:opacity-100 transition-opacity">
            <p className="text-[10px] font-black uppercase tracking-[0.4em]">© 2026 LedgerAI · Crafted for Intelligence</p>
          </footer>
        </main>

        {/* Settings Modal (Re-styled) */}
        <AnimatePresence>
          {showSettings && (
            <>
              <motion.div 
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setShowSettings(false)}
                className="fixed inset-0 bg-[#111827]/40 backdrop-blur-sm z-[80]"
              />
              <motion.div 
                initial={{ opacity: 0, scale: 0.9, y: 30 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.9, y: 30 }}
                className="fixed inset-x-6 top-[10%] bottom-[10%] bg-white rounded-[48px] z-[90] p-10 shadow-2xl max-w-2xl mx-auto flex flex-col"
              >
                <div className="flex justify-between items-center mb-8">
                  <div>
                    <h3 className="text-3xl font-black tracking-tight">환경 설정</h3>
                    <p className="text-xs font-bold text-[#9CA3AF] uppercase mt-1">Budget & Categories</p>
                  </div>
                  <button 
                    onClick={() => setShowSettings(false)}
                    className="w-12 h-12 bg-[#F9FAFB] rounded-full flex items-center justify-center text-[#9CA3AF] hover:text-[#111827] transition-colors"
                  >
                    <X size={20} />
                  </button>
                </div>

                <form onSubmit={handleUpdateBudget} className="flex-1 overflow-y-auto pr-4 custom-scrollbar space-y-10">
                  <section className="space-y-6">
                    <p className="text-[11px] font-black text-[#9CA3AF] uppercase tracking-widest">Monthly Budget</p>
                    <div className="relative">
                      <span className="absolute left-6 top-1/2 -translate-y-1/2 text-lg font-black text-[#D1D5DB]">₩</span>
                      <input 
                        type="number" 
                        placeholder="1,000,000" 
                        value={newBudget}
                        onChange={(e) => setNewBudget(e.target.value)}
                        className="w-full bg-[#F9FAFB] border border-[#F3F4F6] py-6 pl-14 pr-8 rounded-[24px] text-2xl font-black focus:ring-4 focus:ring-blue-50 outline-none transition-all"
                      />
                    </div>
                  </section>

                  <section className="space-y-6">
                    <p className="text-[11px] font-black text-[#9CA3AF] uppercase tracking-widest">Daily Budget Goal (Optional)</p>
                    <div className="relative">
                      <span className="absolute left-6 top-1/2 -translate-y-1/2 text-lg font-black text-[#D1D5DB]">₩</span>
                      <input 
                        type="number" 
                        placeholder="30,000" 
                        value={newDailyBudget}
                        onChange={(e) => setNewDailyBudget(e.target.value)}
                        className="w-full bg-[#F9FAFB] border border-[#F3F4F6] py-6 pl-14 pr-8 rounded-[24px] text-2xl font-black focus:ring-4 focus:ring-blue-50 outline-none transition-all"
                      />
                    </div>
                  </section>

                  <section className="space-y-6">
                    <p className="text-[11px] font-black text-[#9CA3AF] uppercase tracking-widest">Categories</p>
                    
                    <div className="space-y-8">
                      {/* Expense Cats */}
                      <div>
                        <div className="flex items-center justify-between mb-4">
                          <p className="text-xs font-black text-[#EF4444] uppercase">지출 항목 및 예산</p>
                        </div>
                        <div className="grid grid-cols-1 gap-3">
                          {customCategories.expense.map(cat => (
                            <div key={cat.name} className="flex flex-col sm:flex-row sm:items-center gap-3 bg-[#F9FAFB] p-4 rounded-2xl border border-[#F3F4F6] group">
                              <div className="flex items-center gap-3 flex-1">
                                <span className="text-xl w-10 h-10 flex items-center justify-center bg-white rounded-xl shadow-sm">{cat.icon}</span>
                                <span className="text-sm font-bold flex-1">{cat.name}</span>
                              </div>
                              <div className="flex items-center gap-2">
                                <div className="relative w-full sm:w-32">
                                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[10px] font-bold text-slate-300">₩</span>
                                  <input 
                                    type="number"
                                    placeholder="예산"
                                    value={newCategoryBudgets[cat.name] || ''}
                                    onChange={(e) => setNewCategoryBudgets(prev => ({ ...prev, [cat.name]: e.target.value }))}
                                    className="w-full bg-white border border-slate-100 py-2 pl-6 pr-3 rounded-lg text-xs font-bold focus:ring-2 focus:ring-blue-100 outline-none"
                                  />
                                </div>
                                <button 
                                  type="button"
                                  onClick={() => handleDeleteCategory('expense', cat.name)}
                                  className="p-2 text-[#D1D5DB] hover:text-[#EF4444] transition-colors opacity-0 group-hover:opacity-100"
                                >
                                  <X size={16} />
                                </button>
                              </div>
                            </div>
                          ))}
                          <div className="flex gap-2 p-1 bg-[#F3F4F6] rounded-2xl">
                            <input id="new-cat-exp" type="text" placeholder="항목 추가" className="flex-1 bg-transparent border-none px-4 py-3 text-sm font-bold outline-none" />
                            <button 
                              type="button"
                              onClick={() => {
                                const input = document.getElementById('new-cat-exp') as HTMLInputElement;
                                if(input.value) { handleAddCategory('expense', input.value, '✨'); input.value = ''; }
                              }}
                              className="bg-white text-[#2563EB] px-5 rounded-xl text-xs font-black shadow-sm"
                            >추가</button>
                          </div>
                        </div>
                      </div>

                      {/* Income Cats */}
                      <div>
                        <p className="text-xs font-black text-[#10B981] uppercase mb-4">수입 항목</p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          {customCategories.income.map(cat => (
                            <div key={cat.name} className="flex items-center gap-3 bg-[#F9FAFB] p-4 rounded-2xl border border-[#F3F4F6] group">
                              <span className="text-xl w-10 h-10 flex items-center justify-center bg-white rounded-xl shadow-sm">{cat.icon}</span>
                              <span className="text-sm font-bold flex-1">{cat.name}</span>
                              <button 
                                type="button"
                                onClick={() => handleDeleteCategory('income', cat.name)}
                                className="p-2 text-[#D1D5DB] hover:text-[#EF4444] transition-colors opacity-0 group-hover:opacity-100"
                              >
                                <X size={16} />
                              </button>
                            </div>
                          ))}
                          <div className="flex gap-2 p-1 bg-[#F3F4F6] rounded-2xl">
                            <input id="new-cat-inc" type="text" placeholder="항목 추가" className="flex-1 bg-transparent border-none px-4 py-3 text-sm font-bold outline-none" />
                            <button 
                              type="button"
                              onClick={() => {
                                const input = document.getElementById('new-cat-inc') as HTMLInputElement;
                                if(input.value) { handleAddCategory('income', input.value, '✨'); input.value = ''; }
                              }}
                              className="bg-white text-[#2563EB] px-5 rounded-xl text-xs font-black shadow-sm"
                            >추가</button>
                          </div>
                        </div>
                      </div>
                    </div>
                  </section>

                  <div className="sticky bottom-0 bg-white pt-4 pb-2 mt-auto">
                    <button 
                      type="submit"
                      className="w-full bg-[#111827] text-white font-black py-6 rounded-[24px] shadow-2xl hover:bg-black transition-all active:scale-[0.98]"
                    >
                      설정 변경사항 저장
                    </button>
                  </div>
                </form>
              </motion.div>
            </>
          )}
        </AnimatePresence>

        {/* Weekly Report Modal */}
        <AnimatePresence>
          {showWeeklyModal && (
            <>
              <motion.div 
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setShowWeeklyModal(false)}
                className="fixed inset-0 bg-[#111827]/60 backdrop-blur-md z-[100]"
              />
              <motion.div 
                initial={{ opacity: 0, scale: 0.9, y: 40 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.9, y: 40 }}
                className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[90%] max-w-2xl bg-white z-[110] rounded-[48px] shadow-3xl overflow-hidden flex flex-col max-h-[85vh]"
              >
                <div className="p-10 border-b border-[#F3F4F6] flex items-center justify-between">
                  <div className="flex items-center gap-4">
                    <div className="w-14 h-14 bg-blue-100 rounded-3xl flex items-center justify-center text-blue-600">
                      <Sparkles size={28} />
                    </div>
                    <div>
                      <h3 className="text-2xl font-black text-[#111827] tracking-tight">AI 금융 코치 리포트</h3>
                      <p className="text-xs font-bold text-[#2563EB] uppercase tracking-widest mt-1">Weekly Insights</p>
                    </div>
                  </div>
                  <button 
                    onClick={() => setShowWeeklyModal(false)}
                    className="p-3 rounded-full hover:bg-neutral-100 transition-colors"
                  >
                    <X size={24} />
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto p-10 custom-scrollbar">
                  <div className="space-y-8">
                    {profile?.weeklyReport ? (
                      <div className="prose prose-blue max-w-none prose-p:text-sm prose-p:leading-relaxed prose-li:text-sm prose-headings:text-[#111827] prose-headings:font-black prose-headings:tracking-tight">
                        <ReactMarkdown>{profile.weeklyReport}</ReactMarkdown>
                      </div>
                    ) : (
                      <div className="flex flex-col items-center justify-center py-20 gap-4">
                        <div className="w-16 h-16 bg-neutral-50 rounded-full flex items-center justify-center text-[#9CA3AF]">
                          <CalendarCheck2 size={32} />
                        </div>
                        <p className="text-[#9CA3AF] text-sm font-bold">리포트 데이터를 불러오는 중입니다...</p>
                      </div>
                    )}
                  </div>
                </div>

                <div className="p-8 bg-[#F9FAFB] flex flex-col sm:flex-row items-center gap-4">
                  <div className="flex-1">
                    <p className="text-[11px] font-bold text-[#9CA3AF] leading-relaxed">
                      이 리포트는 최근 7일간의 지출 데이터를 바탕으로 생성되었습니다.<br />
                      다음 리포트는 다가오는 일요일에 생성됩니다.
                    </p>
                  </div>
                  <button 
                    onClick={() => setShowWeeklyModal(false)}
                    className="w-full sm:w-auto bg-[#111827] text-white px-8 py-4 rounded-2xl font-black text-sm hover:bg-black transition-all"
                  >
                    확인했습니다
                  </button>
                </div>
              </motion.div>
            </>
          )}
        </AnimatePresence>
      </div>
    </ErrorBoundary>
  );
}
