export type TransactionType = 'income' | 'expense';

export interface UserProfile {
  uid: string;
  email: string;
  displayName?: string;
  monthlyBudget?: number;
  dailyBudget?: number;
  categoryBudgets?: Record<string, number>;
  currency?: string;
  role?: 'admin' | 'user';
  notificationTime?: string; // HH:mm format
  isNotificationEnabled?: boolean;
  customCategories?: {
    expense: { name: string, icon: string }[];
    income: { name: string, icon: string }[];
  };
  weeklyReport?: string;
  lastWeeklyReportDate?: string; // ISO format of the Sunday the report was generated
}

export interface Transaction {
  id?: string;
  uid: string;
  type: TransactionType;
  category: string;
  amount: number;
  memo?: string;
  date: string; // ISO format
  icon?: string;
  isRecurring?: boolean;
}

export const CATEGORIES = {
  expense: [
    { name: '식비', icon: '🍔' },
    { name: '교통', icon: '🚌' },
    { name: '쇼핑', icon: '🛍️' },
    { name: '의료', icon: '🏥' },
    { name: '생활', icon: '🏠' },
    { name: '기타', icon: '✨' },
  ],
  income: [
    { name: '월급', icon: '💰' },
    { name: '용돈', icon: '💸' },
    { name: '이자', icon: '📈' },
    { name: '기타', icon: '✨' },
  ]
};
