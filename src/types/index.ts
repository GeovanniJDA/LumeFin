export type Relationship = 
  'mae'|'pai'|'avo'|'avoa'|'irmao'|'irma'|'tio'|'tia'|'outro'

export type BillStatus = 'pending' | 'paid'
export type CardStatus = 'open' | 'closed' | 'paid'
export type TransactionType = 'to_pay' | 'to_receive'
export type PaymentType = 'cash' | 'installment'
export type TransactionStatus = 'pending' | 'paid'
export type CashFlowEntryType = 'income' | 'expense'

export interface Profile {
  id: string
  username: string | null
  avatar_url: string | null
  updated_at: string
}

export interface NotificationPreferences {
  user_id: string
  email_due_reminders: boolean
  days_before: number
  updated_at: string
}

export interface Dependent {
  id: string
  user_id: string
  name: string
  relationship: Relationship
  notes: string | null
  created_at: string
}

export interface BillCategory {
  id: string
  user_id: string | null
  name: string
  icon: string | null
  is_system: boolean
  created_at: string
}

export interface Bill {
  id: string
  user_id: string
  category_id: string
  amount: number
  due_date: string
  status: BillStatus
  paid_date: string | null
  reference_month: string
  notes: string | null
  created_at: string
  is_recurring: boolean
}

export interface CategoryBudget {
  id: string;
  user_id: string;
  category_id: string;
  reference_month: string;
  limit_amount: number;
  created_at: string;
}

export interface BillDependent {
  bill_id: string
  dependent_id: string
}

export interface CreditCard {
  id: string
  user_id: string
  dependent_id: string | null
  name: string
  due_date: string
  closing_day: number
  invoice_amount: number
  status: CardStatus
  paid_date: string | null
  reference_month: string
  color: string | null
  notes: string | null
  created_at: string
  _purchaseCount?: number
}

export type PurchaseType = 'cash' | 'installment' | 'recurring'

export interface CardPurchase {
  id: string
  user_id: string
  credit_card_id: string
  description: string
  amount: number
  purchase_date: string
  type: PurchaseType
  installments: number
  current_installment: number
  reference_month: string
  notes: string | null
  created_at: string
}

export interface CardPurchaseWithDependents extends CardPurchase {
  dependents: Dependent[]
}

/** Quitação de uma ocorrência (compra em um mês) da fatura do cartão. */
export interface CardPurchaseSettlement {
  id: string
  user_id: string
  card_purchase_id: string
  reference_month: string
  created_at: string
}

export interface DependentTransaction {
  id: string
  user_id: string
  dependent_id: string
  transaction_date: string
  description: string
  amount: number
  type: TransactionType
  payment_type: PaymentType
  installments: number
  manual_paid_installments: number
  /** Legacy counter retained for data reconciliation; new code does not write it. */
  paid_installments: number
  status: TransactionStatus
  settled_date: string | null
  notes: string | null
  created_at: string
}

// Joined types for UI (fetched with relations)
export interface BillWithRelations extends Bill {
  bill_categories: BillCategory
  dependents: Dependent[]
}

export interface CreditCardWithDependents extends CreditCard {
  dependents: Dependent[]
}

export interface TransactionWithDependent extends DependentTransaction {
  dependents: Dependent
  transaction_payments?: { amount: number }[]
}

export interface TransactionPayment {
  id: string
  user_id: string
  transaction_id: string
  amount: number
  payment_date: string
  notes: string | null
  paid_by: string | null
  created_at: string
}

export interface CashFlowEntry {
  id: string
  user_id: string
  entry_date: string
  description: string
  amount: number
  type: CashFlowEntryType
  is_recurring: boolean
  recurrence: 'weekly' | 'monthly' | null
  created_at: string
}

export type EmergencyFundContributionType = 'deposit' | 'withdrawal'

export interface EmergencyFundGoal {
  id: string
  user_id: string
  name: string
  target_amount: number
  target_date: string | null
  notes: string | null
  created_at: string
  updated_at: string
}

export interface EmergencyFundContribution {
  id: string
  goal_id: string
  user_id: string
  amount: number
  type: EmergencyFundContributionType
  contribution_date: string
  notes: string | null
  created_at: string
}

export interface EmergencyFundSummary {
  currentAmount: number
  targetAmount: number
  progressPercentage: number
  remainingAmount: number
  monthTotal: number
  depositsCount: number
  withdrawalsCount: number
  averageDeposit: number
}
