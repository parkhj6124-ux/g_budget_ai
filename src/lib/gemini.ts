import { GoogleGenAI } from "@google/genai";
import { Transaction } from "../types";

export async function analyzeSpending(transactions: Transaction[], monthlyBudget: number) {
  if (transactions.length === 0) {
    return "아직 내역이 없네요! 첫 지출을 기록하면 AI 분석을 시작할게요.";
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
    console.error("Gemini API key is missing or is using the placeholder.");
    return "Gemini API 키가 설정되지 않았습니다. AI Studio의 'Secrets' 메뉴에서 GEMINI_API_KEY 값을 입력한 후, 하단의 'Restart Server' 버튼을 눌러주세요.";
  }

  const ai = new GoogleGenAI({ apiKey });

  const expenseTransactions = transactions.filter(t => t.type === 'expense');
  const totalExpense = expenseTransactions.reduce((acc, t) => acc + t.amount, 0);
  
  const categoryTotals = expenseTransactions.reduce((acc: Record<string, number>, t) => {
    acc[t.category] = (acc[t.category] || 0) + t.amount;
    return acc;
  }, {});

  const sortedCategories = Object.entries(categoryTotals).sort((a, b) => b[1] - a[1]);
  const topCategory = sortedCategories[0];

  const today = new Date().getDate();
  const daysInMonth = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0).getDate();
  const remainingDays = Math.max(1, daysInMonth - today + 1);
  const remainingBudget = monthlyBudget - totalExpense;
  const dailyLimit = Math.max(0, Math.floor(remainingBudget / remainingDays));

  const prompt = `
    사용자의 가계부 데이터를 분석해서 비용 절약과 예산 관리에 도움이 되는 짦고 친근한 조언을 한국어로 해줘.
    
    데이터:
    - 이번 달 총 지출: ${totalExpense.toLocaleString()}원
    - 이번 달 총 예산: ${monthlyBudget.toLocaleString()}원
    - 가장 많이 쓴 카테고리: ${topCategory ? `${topCategory[0]} (${topCategory[1].toLocaleString()}원)` : '없음'}
    - 남은 예산: ${remainingBudget.toLocaleString()}원
    - 남은 일수: ${remainingDays}일
    - 남은 기간 동안 하루 권장 소비액: ${dailyLimit.toLocaleString()}원
    
    요구사항:
    - 3문장 이내로 작성할 것.
    - 현재 지출 상태에 따라 칭찬하거나 경고할 것.
    - 구체적인 절약 팁을 하나 제안할 것.
  `;

  try {
    const response = await ai.models.generateContent({
      model: "gemini-3-flash-preview",
      contents: prompt,
    });

    return response.text || "분석 결과를 생성하지 못했습니다. 잠시 후 다시 시도해주세요.";
  } catch (error) {
    console.error("Gemini Analysis Error:", error);
    return "AI 분석 중 오류가 발생했습니다. 네트워크 상태를 확인하거나 잠시 후 다시 시도해주세요.";
  }
}

export async function generateWeeklyReport(transactions: Transaction[]) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY" || transactions.length === 0) return null;

  const ai = new GoogleGenAI({ apiKey });

  const last7Days = transactions.filter(t => {
    const diff = new Date().getTime() - new Date(t.date).getTime();
    return diff <= 7 * 24 * 60 * 60 * 1000;
  });

  const total = last7Days.filter(t => t.type === 'expense').reduce((s, t) => s + t.amount, 0);
  const byCat = last7Days.filter(t => t.type === 'expense').reduce((acc: Record<string, number>, t) => {
    acc[t.category] = (acc[t.category] || 0) + t.amount;
    return acc;
  }, {});

  const prompt = `
    가계부 데이터를 바탕으로 "주간 지출 리포트"를 작성해줘. 
    형식:
    1. 이번 주 지출 요약 (한 문장)
    2. 지출 패턴 분석 (주요 카테고리 언급)
    3. 다음 주를 위한 절약 팁 3가지 (번호 매겨서 상세히)

    데이터 (최근 7일):
    - 총 지출: ${total.toLocaleString()}원
    - 카테고례별 지출: ${JSON.stringify(byCat)}
    
    친절하고 전문적인 금융 코치 말투로 한국어로 작성할 것. 마크다운 형식을 사용할 것.
  `;

  try {
    const response = await ai.models.generateContent({
      model: "gemini-3-flash-preview",
      contents: prompt,
    });
    return response.text;
  } catch (error) {
    console.error("Weekly Report Error:", error);
    return null;
  }
}
