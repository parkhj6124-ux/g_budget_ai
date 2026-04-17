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
import { 
  Transaction, UserProfile, CATEGORIES, TransactionType 
} from './types';
import { analyzeSpending } from './lib/gemini';
import { motion, AnimatePresence } from 'motion/react';
import { 
  PlusCircle, Wallet, TrendingUp, TrendingDown, LogOut, 
  ChevronRight, Sparkles, Trash2, PieChart as PieChartIcon, 
  Settings, X, Loader2
} from 'lucide-react';
import { 
  PieChart, Pie, Cell, ResponsiveContainer, Tooltip 
} from 'recharts';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { format } from 'date-fns';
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
  const [isAuthReady, setIsAuthReady] = useState(false);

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
      icon: category.icon
    };

    try {
      await addDoc(collection(db, 'users', user.uid, 'transactions'), newTransaction);
      setAmount('');
      setMemo('');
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
            className="bg-white text-blue-600 font-bold px-10 py-4 rounded-2xl shadow-xl hover:bg-blue-50 transition-all active:scale-95 flex items-center gap-3 mx-auto"
          >
            <img src="https://www.gstatic.com/firebasejs/ui/2.0.0/images/layout/google.svg" className="w-6 h-6" alt="Google" />
            구글 계정으로 시작하기
          </button>
        </motion.div>
      </div>
    );
  }

  return (
    <ErrorBoundary>
      <div className="min-h-screen bg-bg-main font-sans text-text-main flex flex-col md:flex-row">
        
        {/* Sidebar (Desktop) / Nav (Mobile) */}
        <aside className="w-full md:w-64 bg-surface border-b md:border-b-0 md:border-r border-border-main p-8 flex flex-col z-30">
          <div className="flex items-center gap-2 mb-12">
            <div className="w-8 h-8 bg-primary rounded-lg flex items-center justify-center text-white">
              <Sparkles size={18} />
            </div>
            <span className="font-extrabold text-xl text-primary tracking-tight">LedgerAI</span>
          </div>

          <nav className="flex flex-col gap-2 flex-1">
            <button className="flex items-center gap-3 px-4 py-3 rounded-xl bg-blue-50 text-primary font-bold text-sm text-left">
              <PieChartIcon size={18} />
              대시보드
            </button>
            <button 
              onClick={() => setShowSettings(true)}
              className="flex items-center gap-3 px-4 py-3 rounded-xl text-text-muted font-medium text-sm text-left hover:bg-neutral-50 transition-colors"
            >
              <Settings size={18} />
              환경 설정
            </button>
            <button 
              onClick={handleLogout}
              className="flex items-center gap-3 px-4 py-3 rounded-xl text-text-muted font-medium text-sm text-left hover:bg-neutral-50 transition-colors mt-auto"
            >
              <LogOut size={18} />
              로그아웃
            </button>
          </nav>

          <div className="mt-8 p-4 bg-neutral-50 rounded-2xl flex items-center gap-3">
            <div className="w-10 h-10 rounded-full overflow-hidden border border-border-main bg-white">
              <img src={user.photoURL || ''} alt={user.displayName || ''} referrerPolicy="no-referrer" />
            </div>
            <div className="overflow-hidden">
              <p className="text-xs font-bold truncate">{user.displayName}</p>
              <p className="text-[10px] text-text-muted truncate">{user.email}</p>
            </div>
          </div>
        </aside>

        {/* Main Content */}
        <main className="flex-1 p-6 md:p-10 lg:grid lg:grid-cols-[1fr,320px] gap-8 overflow-y-auto h-screen custom-scrollbar">
          
          <div className="flex flex-col gap-8">
            {/* Balance Card */}
            <div className="bg-primary text-white p-8 rounded-[32px] shadow-2xl shadow-blue-200 relative overflow-hidden">
              <div className="absolute top-0 right-0 p-8 opacity-10">
                <Wallet size={120} />
              </div>
              <p className="text-blue-100 text-sm font-medium mb-2">남은 한 달 예산</p>
              <h2 className="text-4xl font-black mb-6">
                {(totals.balance).toLocaleString()}원
              </h2>
              
              <div className="space-y-3">
                <div className="w-full bg-white/20 h-2 rounded-full overflow-hidden">
                  <motion.div 
                    initial={{ width: 0 }}
                    animate={{ width: `${budgetProgress.percent}%` }}
                    className="h-full bg-white/60"
                  />
                </div>
                <div className="flex justify-between text-[11px] font-bold text-blue-100">
                  <span>사용액: {totals.expense.toLocaleString()}원</span>
                  <span>총 예산: {(profile?.monthlyBudget || 1000000).toLocaleString()}원</span>
                </div>
              </div>
            </div>

            {/* AI Advisor */}
            <div className="bg-[#FFFBEB] border border-[#FEF3C7] p-6 rounded-[24px] flex gap-4">
              <div className="text-2xl mt-1">🤖</div>
              <div>
                <p className="text-[#92400E] font-bold text-base mb-1">스마트 소비 분석</p>
                <p className="text-[#B45309] text-sm leading-relaxed min-h-[1.25rem]">
                  {analyzing ? (
                    <span className="flex items-center gap-2 animate-pulse">
                      <Loader2 size={14} className="animate-spin" />
                      당신의 소비 패턴을 분석하고 있습니다...
                    </span>
                  ) : (
                    aiAdvice || "분석 버튼을 눌러 스마트한 조언을 받아보세요."
                  )}
                </p>
                {!analyzing && (
                  <button 
                    onClick={runAnalysis}
                    className="mt-3 text-[10px] font-bold uppercase tracking-widest text-amber-600/60 hover:text-amber-600 flex items-center gap-1"
                  >
                    새로고침
                  </button>
                )}
              </div>
            </div>

            {/* Transactions Section */}
            <div>
              <div className="flex justify-between items-center mb-6">
                <h3 className="font-bold text-xl">최근 거래 내역</h3>
                <span className="text-primary text-xs font-bold cursor-pointer hover:underline">모두 보기</span>
              </div>
              
              <div className="flex flex-col gap-3">
                <AnimatePresence mode='popLayout'>
                  {transactions.map((t) => (
                    <motion.div 
                      layout
                      key={t.id}
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, scale: 0.95 }}
                      className="group bg-surface p-4 rounded-2xl flex items-center gap-4 border border-border-main hover:border-primary/20 hover:shadow-md transition-all"
                    >
                      <div className="w-12 h-12 bg-neutral-50 rounded-xl flex items-center justify-center text-2xl group-hover:bg-blue-50 transition-colors shadow-sm">
                        {t.icon || '✨'}
                      </div>
                      <div className="flex-1">
                        <p className="font-bold text-sm text-text-main">{t.category}</p>
                        <p className="text-[10px] text-text-muted font-medium">
                          {format(new Date(t.date), 'MM월 dd일 HH:mm')}
                        </p>
                      </div>
                      <div className="flex items-center gap-4">
                        <div className="text-right">
                          <p className={cn(
                            "font-bold text-sm",
                            t.type === 'expense' ? "text-danger" : "text-success"
                          )}>
                            {t.type === 'expense' ? '-' : '+'}{t.amount.toLocaleString()}원
                          </p>
                          {t.memo && <p className="text-[10px] text-text-muted truncate max-w-[100px]">{t.memo}</p>}
                        </div>
                        <button 
                          onClick={() => deleteTransaction(t.id!)}
                          className="opacity-0 group-hover:opacity-100 text-neutral-300 hover:text-danger p-1 transition-all"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </motion.div>
                  ))}
                </AnimatePresence>
                {transactions.length === 0 && (
                  <div className="py-20 text-center bg-surface border border-border-main rounded-2xl border-dashed">
                    <p className="text-text-muted text-sm font-medium italic">기록된 거래가 없습니다</p>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Right Panel */}
          <div className="flex flex-col gap-6 mt-8 lg:mt-0">
            {/* Quick Add Form */}
            <div className="card-minimal border-none shadow-xl bg-white ring-1 ring-border-main">
              <p className="text-[10px] font-black text-text-muted uppercase tracking-widest mb-6">Quick Entry</p>
              
              <div className="flex p-1 bg-neutral-100 rounded-xl mb-6">
                <button 
                  onClick={() => setType('expense')}
                  className={cn("flex-1 py-2 rounded-lg text-xs font-bold transition-all", type === 'expense' ? "bg-white shadow-sm text-danger" : "text-text-muted")}
                >지출</button>
                <button 
                  onClick={() => setType('income')}
                  className={cn("flex-1 py-2 rounded-lg text-xs font-bold transition-all", type === 'income' ? "bg-white shadow-sm text-success" : "text-text-muted")}
                >수입</button>
              </div>

              <form onSubmit={handleSubmit} className="space-y-4">
                <select 
                  value={category.name}
                  onChange={(e) => setCategory(customCategories[type].find(c => c.name === e.target.value) || customCategories[type][0])}
                  className="input-minimal appearance-none bg-[url('data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMTMiIGhlaWdodD0iOCIgdmlld0JveD0iMCAwIDEzIDgiIGZpbGw9Im5vbmUiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHBhdGggZD0iTTEuNSAxbDUgNSA1LTUiIHN0cm9rZT0iIzZCNzI4MCIgc3Ryb2tlLXdpZHRoPSIxLjUiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCIvPjwvc3ZnPg==')] bg-[length:12px] bg-[right_16px_center] bg-no-repeat"
                >
                  {customCategories[type].map(c => <option key={c.name} value={c.name}>{c.icon} {c.name}</option>)}
                </select>
                <input 
                  type="number" 
                  placeholder="금액 (원)" 
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className="input-minimal font-bold text-lg"
                />
                <input 
                  type="text" 
                  placeholder="메모를 입력하세요" 
                  value={memo}
                  onChange={(e) => setMemo(e.target.value)}
                  className="input-minimal text-xs"
                />
                <button type="submit" disabled={!amount} className="btn-primary-minimal w-full flex items-center justify-center gap-2">
                  <PlusCircle size={18} />
                  기록 추가
                </button>
              </form>
            </div>

            {/* Stats Summary */}
            <div className="card-minimal">
              <p className="text-[10px] font-black text-text-muted uppercase tracking-widest mb-4">Account Summary</p>
              <div className="space-y-4">
                <div className="flex justify-between items-center pb-3 border-b border-border-main border-dashed">
                  <span className="text-xs text-text-muted">총 수입</span>
                  <span className="text-sm font-bold text-success">+{totals.income.toLocaleString()}원</span>
                </div>
                <div className="flex justify-between items-center pb-3 border-b border-border-main border-dashed">
                  <span className="text-xs text-text-muted">총 지출</span>
                  <span className="text-sm font-bold text-danger">-{totals.expense.toLocaleString()}원</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-xs text-text-muted">순 자산</span>
                  <span className="text-sm font-bold text-primary">{totals.balance.toLocaleString()}원</span>
                </div>
              </div>
            </div>

            {/* Daily Allowance Widget */}
            <div className="p-6 rounded-[24px] bg-[#F0FDFA] border border-[#CCFBF1]">
              <p className="text-[10px] font-black text-[#0D9488] uppercase tracking-widest mb-2">Daily Allowance</p>
              <p className="text-2xl font-black text-[#0F766E]">
                {profile?.dailyBudget ? (
                  (profile.dailyBudget - transactions.filter(t => t.type === 'expense' && format(new Date(t.date), 'yyyy-MM-dd') === format(new Date(), 'yyyy-MM-dd')).reduce((s, t) => s + t.amount, 0)).toLocaleString()
                ) : (
                  budgetProgress.daily.toLocaleString()
                )}원
              </p>
              <p className="text-[11px] text-[#14B8A6] mt-1 font-medium italic">오늘의 목표를 달성하기 위한 잔여 예산</p>
            </div>

          </div>
        </main>

          {/* Settings Modal */}
          <AnimatePresence>
            {showSettings && (
              <>
                <motion.div 
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  onClick={() => setShowSettings(false)}
                  className="fixed inset-0 bg-neutral-900/40 backdrop-blur-sm z-40"
                />
                <motion.div 
                  initial={{ opacity: 0, scale: 0.9, y: 20 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.9, y: 20 }}
                  className="fixed inset-x-6 top-[20%] bg-white rounded-[2.5rem] z-50 p-8 shadow-2xl max-w-sm mx-auto"
                >
                  <div className="flex justify-between items-center mb-6">
                    <h3 className="text-xl font-bold">환경 설정</h3>
                    <button 
                      onClick={() => setShowSettings(false)}
                      className="w-8 h-8 bg-neutral-100 rounded-full flex items-center justify-center text-neutral-500"
                    >
                      <X size={16} />
                    </button>
                  </div>

                  <form onSubmit={handleUpdateBudget} className="space-y-6 max-h-[60vh] overflow-y-auto pr-2 custom-scrollbar">
                    <div className="space-y-4">
                      <div>
                        <label className="text-[10px] font-black text-neutral-400 uppercase tracking-tighter mb-1 block px-1">기본 예산 설정</label>
                        <div className="space-y-3">
                          <div className="relative">
                            <span className="absolute left-4 top-1/2 -translate-y-1/2 text-[10px] font-bold text-neutral-400">월간</span>
                            <input 
                              type="number" 
                              placeholder="1,000,000" 
                              value={newBudget}
                              onChange={(e) => setNewBudget(e.target.value)}
                              className="w-full bg-neutral-50 border border-neutral-100 p-3 pl-12 rounded-xl text-sm font-bold focus:ring-2 focus:ring-blue-600/10 outline-none"
                            />
                            <span className="absolute right-4 top-1/2 -translate-y-1/2 text-[10px] font-bold text-neutral-300">원</span>
                          </div>
                          <div className="relative">
                            <span className="absolute left-4 top-1/2 -translate-y-1/2 text-[10px] font-bold text-neutral-400">일간</span>
                            <input 
                              type="number" 
                              placeholder="권장액 자동 계산" 
                              value={newDailyBudget}
                              onChange={(e) => setNewDailyBudget(e.target.value)}
                              className="w-full bg-neutral-50 border border-neutral-100 p-3 pl-12 rounded-xl text-sm font-bold focus:ring-2 focus:ring-blue-600/10 outline-none"
                            />
                            <span className="absolute right-4 top-1/2 -translate-y-1/2 text-[10px] font-bold text-neutral-300">원</span>
                          </div>
                        </div>
                      </div>

                      <div className="pt-2 border-t border-neutral-50">
                        <label className="text-[10px] font-black text-neutral-400 uppercase tracking-tighter mb-3 block px-1">카테고리 관리</label>
                        <div className="space-y-4">
                          {/* Expense Categories */}
                          <div>
                            <p className="text-[9px] font-bold text-danger mb-2 px-1">지출 카테고리</p>
                            <div className="grid grid-cols-1 gap-2">
                              {customCategories.expense.map(cat => (
                                <div key={cat.name} className="flex items-center gap-3 bg-neutral-50 p-2 rounded-xl border border-neutral-100/50">
                                  <span className="text-lg w-8 h-8 flex items-center justify-center bg-white rounded-lg shadow-sm">{cat.icon}</span>
                                  <span className="text-[11px] font-bold text-neutral-600 flex-1">{cat.name}</span>
                                  <div className="relative w-24">
                                    <input 
                                      type="number" 
                                      placeholder="예산"
                                      value={newCategoryBudgets[cat.name] || ''}
                                      onChange={(e) => {
                                        setNewCategoryBudgets(prev => ({
                                          ...prev,
                                          [cat.name]: e.target.value
                                        }));
                                      }}
                                      className="w-full bg-white border-none py-1.5 px-3 pr-6 rounded-lg text-xs font-bold text-right focus:ring-2 focus:ring-blue-600/10 outline-none"
                                    />
                                    <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[8px] font-bold text-neutral-300">원</span>
                                  </div>
                                  <button 
                                    type="button"
                                    onClick={() => handleDeleteCategory('expense', cat.name)}
                                    className="text-neutral-300 hover:text-danger p-1"
                                  >
                                    <X size={14} />
                                  </button>
                                </div>
                              ))}
                              <div className="flex gap-2">
                                <input id="new-exp-cat" type="text" placeholder="새 카테고리" className="flex-1 bg-neutral-50 border border-neutral-100 p-2 rounded-xl text-xs outline-none focus:ring-1 focus:ring-blue-600/10" />
                                <button 
                                  type="button"
                                  onClick={() => {
                                    const input = document.getElementById('new-exp-cat') as HTMLInputElement;
                                    if (input.value) {
                                      handleAddCategory('expense', input.value, '✨');
                                      input.value = '';
                                    }
                                  }}
                                  className="bg-blue-600 text-white px-3 rounded-xl text-xs font-bold"
                                >추가</button>
                              </div>
                            </div>
                          </div>

                          {/* Income Categories */}
                          <div>
                            <p className="text-[9px] font-bold text-success mb-2 px-1">수입 카테고리</p>
                            <div className="grid grid-cols-1 gap-2">
                              {customCategories.income.map(cat => (
                                <div key={cat.name} className="flex items-center gap-3 bg-neutral-50 p-2 rounded-xl border border-neutral-100/50">
                                  <span className="text-lg w-8 h-8 flex items-center justify-center bg-white rounded-lg shadow-sm">{cat.icon}</span>
                                  <span className="text-[11px] font-bold text-neutral-600 flex-1">{cat.name}</span>
                                  <button 
                                    type="button"
                                    onClick={() => handleDeleteCategory('income', cat.name)}
                                    className="text-neutral-300 hover:text-danger p-1"
                                  >
                                    <X size={14} />
                                  </button>
                                </div>
                              ))}
                              <div className="flex gap-2">
                                <input id="new-inc-cat" type="text" placeholder="새 카테고리" className="flex-1 bg-neutral-50 border border-neutral-100 p-2 rounded-xl text-xs outline-none focus:ring-1 focus:ring-blue-600/10" />
                                <button 
                                  type="button"
                                  onClick={() => {
                                    const input = document.getElementById('new-inc-cat') as HTMLInputElement;
                                    if (input.value) {
                                      handleAddCategory('income', input.value, '✨');
                                      input.value = '';
                                    }
                                  }}
                                  className="bg-blue-600 text-white px-3 rounded-xl text-xs font-bold"
                                >추가</button>
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="pt-4 sticky bottom-0 bg-white">
                      <button 
                        type="submit"
                        className="w-full bg-blue-600 text-white font-bold py-4 rounded-2xl shadow-lg shadow-blue-100 transition-all active:scale-[0.98]"
                      >
                        설정 저장하기
                      </button>
                    </div>
                  </form>

                  <div className="mt-8 pt-6 border-t border-neutral-50 flex flex-col items-center gap-4">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-full overflow-hidden border border-neutral-100">
                        <img src={user.photoURL || ''} alt={user.displayName || ''} referrerPolicy="no-referrer" />
                      </div>
                      <div>
                        <p className="text-xs font-bold">{user.displayName}</p>
                        <p className="text-[10px] text-neutral-400">{user.email}</p>
                      </div>
                    </div>
                  </div>
                </motion.div>
              </>
            )}
          </AnimatePresence>
      </div>
    </ErrorBoundary>
  );
}
