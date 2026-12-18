import { buildSchemaFromTemplates, t, type TplTable } from './builder';
import type { Schema } from '../types';

export interface TemplateInfo {
  id: string;
  name: string;
  description: string;
  tables: number;
  defaultRecords: number;
}

const TEMPLATES: Record<string, { name: string; description: string; defaultRecords: number; tables: TplTable[] }> = {
  ecommerce: {
    name: 'E-commerce',
    description: 'Customers, catalog, orders, payments, reviews and product images.',
    defaultRecords: 100_000,
    tables: [
      t('countries', 0.05, ['name:country!', 'code:currency']),
      t('categories', 0.2, ['name:category', 'description:sentence?']),
      t('customers', 6, ['first_name:firstName', 'last_name:lastName', 'email:email!', 'phone:phone?', 'birth_date:birthdate?', 'created_at:datetime'], ['country_id->countries']),
      t('addresses', 8, ['street:street', 'city:city', 'state:state', 'zip:zip', 'label:choice(home|work|other)'], ['customer_id->customers']),
      t('products', 4, ['name:productName', 'sku:sku!', 'description:paragraph', 'price:price(5..900)', 'stock:integer(0..500)', 'attributes:json(200..700)?'], ['category_id->categories']),
      t('orders', 12, ['status:choice(pending|paid|shipped|delivered|cancelled)', 'total:price(10..2000)', 'placed_at:datetime'], ['customer_id->customers', 'shipping_address_id->addresses?']),
      t('order_items', 30, ['quantity:integer(1..8)', 'unit_price:price(5..900)'], ['order_id->orders', 'product_id->products']),
      t('payments', 11, ['method:choice(card|paypal|bank|cod)', 'amount:price(10..2000)', 'paid_at:datetime'], ['order_id->orders']),
      t('reviews', 8, ['rating:rating', 'comment:sentence', 'created_at:datetime'], ['product_id->products', 'customer_id->customers']),
      t('product_images', 1.5, ['file_name:word', 'image:blob(2048..16384)'], ['product_id->products']),
    ],
  },
  crm: {
    name: 'CRM',
    description: 'Accounts, contacts, leads, opportunities, activities and campaigns.',
    defaultRecords: 100_000,
    tables: [
      t('sales_reps', 0.3, ['full_name:fullName', 'email:email!', 'region:state']),
      t('accounts', 3, ['name:company', 'industry:category', 'website:url', 'annual_revenue:price(100000..90000000)', 'created_at:datetime'], ['owner_id->sales_reps']),
      t('contacts', 8, ['first_name:firstName', 'last_name:lastName', 'email:email!', 'phone:phone?', 'title:jobTitle'], ['account_id->accounts']),
      t('leads', 10, ['full_name:fullName', 'email:email', 'source:choice(web|referral|event|ads|cold)', 'status:choice(new|contacted|qualified|lost)', 'score:integer(0..100)'], ['owner_id->sales_reps']),
      t('opportunities', 5, ['name:title', 'stage:choice(prospect|proposal|negotiation|won|lost)', 'amount:price(1000..250000)', 'close_date:date'], ['account_id->accounts', 'owner_id->sales_reps']),
      t('activities', 25, ['type:choice(call|email|meeting|task)', 'subject:title', 'notes:paragraph?', 'occurred_at:datetime'], ['contact_id->contacts', 'owner_id->sales_reps']),
      t('campaigns', 0.4, ['name:title', 'budget:price(1000..100000)', 'start_date:date', 'end_date:date']),
      t('campaign_members', 12, ['status:choice(sent|opened|clicked|converted)'], ['campaign_id->campaigns', 'contact_id->contacts'], true),
      t('notes', 10, ['body:paragraph', 'created_at:datetime', 'meta:json(150..500)?'], ['account_id->accounts']),
    ],
  },
  hrms: {
    name: 'HRMS',
    description: 'Departments, employees (with manager hierarchy), attendance, leave, payroll, reviews and training.',
    defaultRecords: 100_000,
    tables: [
      t('departments', 0.05, ['name:department!', 'budget:price(100000..5000000)']),
      t('job_positions', 0.15, ['title:jobTitle', 'min_salary:price(30000..60000)', 'max_salary:price(60000..200000)'], ['department_id->departments']),
      t('employees', 4, ['first_name:firstName', 'last_name:lastName', 'email:email!', 'phone:phone?', 'hired_at:date', 'salary:price(30000..180000)', 'gender:gender', 'birth_date:birthdate'], ['department_id->departments', 'position_id->job_positions', 'manager_id->employees?']),
      t('attendance', 40, ['work_date:date', 'check_in:datetime', 'check_out:datetime', 'status:choice(present|absent|remote|late)'], ['employee_id->employees']),
      t('leave_requests', 6, ['type:choice(annual|sick|unpaid|parental)', 'start_date:date', 'end_date:date', 'status:choice(pending|approved|rejected)'], ['employee_id->employees']),
      t('payroll', 14, ['period:date', 'gross:price(2000..15000)', 'tax:price(200..4000)', 'net:price(1500..12000)'], ['employee_id->employees']),
      t('performance_reviews', 5, ['rating:rating', 'comments:paragraph', 'reviewed_at:date'], ['employee_id->employees']),
      t('employee_documents', 1.5, ['name:title', 'file:blob(4096..32768)'], ['employee_id->employees']),
      t('training_courses', 0.1, ['title:title', 'hours:integer(1..40)']),
      t('employee_trainings', 3, ['completed:boolean', 'completed_at:date?'], ['employee_id->employees', 'course_id->training_courses'], true),
    ],
  },
  banking: {
    name: 'Banking',
    description: 'Branches, customers, accounts, cards, transactions, loans and statements.',
    defaultRecords: 100_000,
    tables: [
      t('branches', 0.05, ['name:company', 'city:city', 'country:country', 'code:sku!']),
      t('customers', 3, ['first_name:firstName', 'last_name:lastName', 'email:email!', 'phone:phone?', 'birth_date:birthdate', 'kyc_verified:boolean'], ['branch_id->branches']),
      t('accounts', 5, ['account_number:accountNumber!', 'type:choice(checking|savings|business)', 'balance:price(0..250000)', 'currency:currency', 'opened_at:date'], ['customer_id->customers']),
      t('cards', 4, ['card_last4:zip', 'network:choice(visa|mastercard|amex)', 'expires:date', 'active:boolean'], ['account_id->accounts']),
      t('transactions', 50, ['type:choice(deposit|withdrawal|transfer|payment)', 'amount:price(1..5000)', 'description:sentence', 'created_at:datetime'], ['account_id->accounts']),
      t('beneficiaries', 2, ['name:fullName', 'account_number:accountNumber', 'bank:company'], ['customer_id->customers']),
      t('loans', 1.5, ['principal:price(1000..500000)', 'interest_rate:decimal(2..18)', 'term_months:integer(6..360)', 'status:choice(active|paid|defaulted)'], ['customer_id->customers']),
      t('loan_payments', 15, ['amount:price(100..5000)', 'paid_at:datetime'], ['loan_id->loans']),
      t('statements', 3, ['period:date', 'summary:json(300..900)', 'pdf:blob(8192..65536)?'], ['account_id->accounts']),
    ],
  },
  hospital: {
    name: 'Hospital',
    description: 'Departments, doctors, patients, appointments, prescriptions, admissions and billing.',
    defaultRecords: 100_000,
    tables: [
      t('departments', 0.05, ['name:department!', 'floor:integer(1..12)']),
      t('doctors', 0.6, ['first_name:firstName', 'last_name:lastName', 'email:email!', 'specialty:choice(cardiology|neurology|oncology|pediatrics|orthopedics|general)'], ['department_id->departments']),
      t('patients', 10, ['first_name:firstName', 'last_name:lastName', 'email:email?', 'phone:phone', 'birth_date:birthdate', 'gender:gender', 'blood_type:choice(A+|A-|B+|B-|O+|O-|AB+|AB-)', 'address:street']),
      t('appointments', 25, ['scheduled_at:datetime', 'status:choice(booked|completed|cancelled|no_show)', 'reason:sentence'], ['patient_id->patients', 'doctor_id->doctors']),
      t('medicines', 0.4, ['name:productName', 'dosage:choice(5mg|10mg|50mg|100mg|250mg)', 'unit_price:price(1..200)']),
      t('prescriptions', 12, ['issued_at:date', 'notes:sentence?'], ['patient_id->patients', 'doctor_id->doctors']),
      t('prescription_items', 20, ['quantity:integer(1..30)', 'instructions:sentence'], ['prescription_id->prescriptions', 'medicine_id->medicines'], true),
      t('lab_tests', 8, ['name:choice(CBC|Lipid panel|HbA1c|X-Ray|MRI|ECG)', 'result:json(200..700)', 'taken_at:datetime'], ['patient_id->patients']),
      t('admissions', 3, ['admitted_at:datetime', 'discharged_at:datetime?', 'ward:choice(ICU|General|Maternity|Emergency)'], ['patient_id->patients']),
      t('billing', 9, ['amount:price(20..20000)', 'status:choice(pending|paid|insurance|overdue)', 'billed_at:date'], ['patient_id->patients']),
      t('medical_records', 2, ['summary:paragraph', 'scan:blob(16384..131072)?'], ['patient_id->patients']),
    ],
  },
};

export function listTemplates(): TemplateInfo[] {
  return Object.entries(TEMPLATES).map(([id, v]) => ({ id, name: v.name, description: v.description, tables: v.tables.length, defaultRecords: v.defaultRecords }));
}

export function buildTemplate(id: string, totalRecords?: number): Schema {
  const tpl = TEMPLATES[id];
  if (!tpl) throw new Error(`Unknown template "${id}"`);
  return buildSchemaFromTemplates(tpl.tables, totalRecords ?? tpl.defaultRecords);
}
