import React, { useState, useEffect, useMemo, useRef } from 'react';
import { signInAnonymously, onAuthStateChanged, signInWithCustomToken, signInWithEmailAndPassword } from 'firebase/auth';
import { doc, setDoc, collection, onSnapshot, addDoc, updateDoc, deleteDoc } from 'firebase/firestore';

import { auth, db, firebaseErrorMsg, appId } from './firebase';
import { 
  MenuItem, CartItem, ClientData, OrderData, StockItem, RegisterConfig, SessionData, ChatMessage,
  DgiConfig, CfeDocument, SupportTicket, MenuShortage
} from './types';
import { DEFAULT_MENU, DEFAULT_TOPPINGS, calculateToppingsCost, WARNING_THRESHOLDS } from './data/defaultMenu';
import { 
  exportToCSV, 
  exportOrdersToCSV, 
  exportOrdersToPDF, 
  exportSessionsToCSV, 
  exportMenuToCSV, 
  exportMenuToPDF, 
  exportStockToCSV 
} from './utils/exports';
import { printOrderTicket, printCashClosureTicket, printFullAccountingReport, CashClosureReportData } from './utils/printTicket';
import { Icon } from './components/Icon';
import { OrderCard } from './components/OrderCard';
import { KdsMonitor } from './components/KdsMonitor';
import { PosWizard } from './components/PosWizard';
import { ToppingModal } from './components/ToppingModal';
import { CrmClientsTab } from './components/CrmClientsTab';
import { SupportTab } from './components/SupportTab';
import { OperationsManualTab } from './components/OperationsManualTab';
import { ImportHistoryExcelModal } from './components/ImportHistoryExcelModal';
import { ImportMenuModal } from './components/ImportMenuModal';
import { ImportStockModal } from './components/ImportStockModal';
import { WhatsAppOrderParserModal } from './components/WhatsAppOrderParserModal';
import { CustomerObjectionsModal } from './components/CustomerObjectionsModal';
import { DeliveryRiderTab } from './components/DeliveryRiderTab';
import { StaffPerformanceTab } from './components/StaffPerformanceTab';
import { DEFAULT_DGI_CONFIG, createCfeDocumentFromOrder } from './utils/dgiCfe';
import { ParsedVoiceOrder } from './utils/voiceOrderParser';

const NEXTCRM_EMBEDDED_DEMO = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('nextcrmDemo') === '1';

export type UserRole = 'admin' | 'cajero' | 'mozo' | 'delivery';

export const detectRoleFromIdentity = (input: string): { role: UserRole; displayName: string } => {
  const normalized = input.trim().toLowerCase();

  // 1. Delivery drivers (generic White Label identities)
  if (normalized.includes('fefo') || normalized === 'delivery1' || normalized.includes('delivery 1') || normalized.includes('repartidor1')) {
    return {
      role: 'delivery',
      displayName: '🏍️ Delivery 1 • Fefo'
    };
  }
  if (normalized.includes('caetano') || normalized === 'delivery2' || normalized.includes('delivery 2') || normalized.includes('repartidor2')) {
    return {
      role: 'delivery',
      displayName: '🏍️ Delivery 2 • Caetano'
    };
  }
  if (normalized.includes('samuel') || normalized === 'delivery3' || normalized.includes('delivery 3') || normalized.includes('repartidor3')) {
    return {
      role: 'delivery',
      displayName: '🏍️ Delivery 3 • Samuel'
    };
  }

  // Generic Delivery Driver / Repartidor (delivery, moto, cadete, etc.)
  if (
    normalized.includes('delivery') || 
    normalized.includes('repartidor') || 
    normalized.includes('moto') || 
    normalized.includes('cadete') || 
    normalized.includes('chofer') ||
    normalized.startsWith('del')
  ) {
    const numMatch = normalized.match(/\d+/);
    const numStr = numMatch ? ` #${numMatch[0]}` : '';
    return {
      role: 'delivery',
      displayName: `🏍️ Repartidor Delivery${numStr}`
    };
  }

  // 2. Mozo / Salón (mozo1, mozo2, moza1, salon1, camarero1, etc.)
  if (
    normalized.includes('mozo') || 
    normalized.includes('moza') || 
    normalized.includes('salon') || 
    normalized.includes('salón') || 
    normalized.includes('camarero') || 
    normalized.includes('mesero')
  ) {
    const numMatch = normalized.match(/\d+/);
    const numStr = numMatch ? ` #${numMatch[0]}` : '';
    return {
      role: 'mozo',
      displayName: `🍽️ Mozo / Salón${numStr}`
    };
  }

  // 3. Cajera / Cajero (cajera1, cajera2, cajera3, cajero1, caja1, etc.)
  if (
    normalized.includes('cajero') || 
    normalized.includes('cajera') || 
    normalized.includes('caja')
  ) {
    const numMatch = normalized.match(/\d+/);
    const numStr = numMatch ? ` #${numMatch[0]}` : '';
    return {
      role: 'cajero',
      displayName: `💵 Cajera / Cajero${numStr}`
    };
  }

  // 4. Dueño / Administrador / Supervisor
  if (
    normalized.includes('admin') || 
    normalized.includes('dueño') || 
    normalized.includes('dueno') || 
    normalized.includes('propietario') || 
    normalized.includes('supervisor') || 
    normalized.includes('gerente')
  ) {
    return {
      role: 'admin',
      displayName: '👑 Dueño / Administrador'
    };
  }

  // Fallback default
  return {
    role: 'cajero',
    displayName: `💵 Operador (${input.trim()})`
  };
};

const normalizePrintedMenuName = (value: string = '') =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[“”"'´`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const applyPrintedMenuPrice = (item: MenuItem): MenuItem => {
  const n = normalizePrintedMenuName(item.name || '');

  const rules: Array<{ tests: string[]; name: string; price: number }> = [
    {
      tests: ['mila en dos panes completa', 'milanesa en dos panes completa'],
      name: 'Mila en dos panes completa c/fritas',
      price: 690
    },
    {
      tests: ['mila clasica', 'milanesa clasica'],
      name: 'Mila clásica c/fritas',
      price: 320
    },
    {
      tests: ['mila completa en 1 pan', 'milanesa completa en 1 pan', 'milanesa completa'],
      name: 'Mila completa en 1 pan',
      price: 450
    },
    {
      tests: ['mila el arbol', 'milanesa el arbol', 'milanesa del arbol', 'milanesa de arbol'],
      name: 'Mila "El Árbol"',
      price: 550
    },
    {
      tests: ['mila napolitana', 'milanesa napolitana', 'napolitana con fritas'],
      name: 'Mila Napolitana',
      price: 450
    },
    {
      tests: ['chivito al pan', 'chivito completo'],
      name: 'Chivito al pan c/fritas',
      price: 480
    },
    {
      tests: ['chivito de la casa', 'chivito el arbol', 'chivito del arbol'],
      name: 'Chivito de la casa c/fritas',
      price: 550
    },
    {
      tests: ['nuggets con fritas', 'nuggets fritas', 'nuggets fritas'],
      name: 'Nuggets con fritas (10 unidades)',
      price: 320
    },
    {
      tests: ['nuggets rellenas con cheddar', 'nuggets rellenos con cheddar', 'nuggets rellenas cheddar'],
      name: 'Nuggets rellenas con cheddar c/fritas (10 unidades)',
      price: 380
    },
    {
      tests: ['papas fritas chica', 'papas fritas chicas'],
      name: 'Papas Fritas chica',
      price: 180
    },
    {
      tests: ['papas fritas grande', 'papas fritas grandes'],
      name: 'Papas Fritas grande',
      price: 230
    },
    {
      tests: ['papas fritas con cheddar y bacon', 'papas fritas cheddar y bacon'],
      name: 'Papas Fritas con cheddar y bacon',
      price: 350
    }
  ];

  const rule = rules.find(r => r.tests.some(test => n.includes(test)));
  return rule ? { ...item, name: rule.name, price: rule.price } : item;
};

const canonicalMenuCategory = (value: string = ''): string => {
  const clean = value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();

  if (
    clean.includes('promo') ||
    clean.includes('promocion') ||
    clean.includes('combo') ||
    clean.includes('oferta')
  ) {
    return 'promos';
  }

  return clean || 'pizzas';
};

export default function App() {
  const [activeTab, setActiveTab] = useState(() => {
    if (typeof window !== 'undefined') {
      try {
        const savedUser = localStorage.getItem('nextcrm_user') || 'admin';
        return localStorage.getItem(`nextcrm_active_tab_${savedUser}`) || 'pos';
      } catch {}
    }
    return 'pos';
  });
  const [posStep, setPosStep] = useState<1 | 2 | 3>(1);
  const [posHomeResetKey, setPosHomeResetKey] = useState(0);
  const [showKdsFullscreenModal, setShowKdsFullscreenModal] = useState(false);
  const [isImportMenuModalOpen, setIsImportMenuModalOpen] = useState(false);
  const [isImportStockModalOpen, setIsImportStockModalOpen] = useState(false);
  const [user, setUser] = useState<any>(null);
  const [orders, setOrders] = useState<OrderData[]>([]);
  const [clients, setClients] = useState<ClientData[]>([]);
  const clientRecoverySignatureRef = useRef<string>('');
  const [sessions, setSessions] = useState<SessionData[]>([]);
  const [register, setRegister] = useState<RegisterConfig>({ 
    isOpen: false, initialCash: 0, currentCash: 0, sessionId: null, isLoaded: false, currentStock: {}, initialStock: {} 
  });
  const [stockItems, setStockItems] = useState<StockItem[]>([]);
  const [menuShortages, setMenuShortages] = useState<MenuShortage[]>([]);
  const [shortageModalOpen, setShortageModalOpen] = useState(false);
  const [shortageForm, setShortageForm] = useState<{ keyword: string; mode: 'warn' | 'block'; note: string }>({
    keyword: '',
    mode: 'warn',
    note: ''
  });
  const [uiMessage, setUiMessage] = useState<{ text: string; type: string } | null>(null);

  // DGI Facturación Electrónica & Soporte
  const [dgiConfig, setDgiConfig] = useState<DgiConfig>(DEFAULT_DGI_CONFIG);
  const [cfeDocuments, setCfeDocuments] = useState<CfeDocument[]>([]);
  const [supportTickets, setSupportTickets] = useState<SupportTicket[]>([]);
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [auditLastSeen, setAuditLastSeen] = useState<number>(() => {
    if (typeof window === 'undefined') return 0;
    return Number(localStorage.getItem('elarbol_audit_last_seen') || 0);
  });
  
  const [cart, setCart] = useState<CartItem[]>([]);
  const [clientSearch, setClientSearch] = useState('');
  const [globalSearch, setGlobalSearch] = useState('');
  const [currentDateTime, setCurrentDateTime] = useState(() => new Date());
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [forceReconnect, setForceReconnect] = useState(0); 
  
  const [firebaseStatus, setFirebaseStatus] = useState({ 
    connected: false, uid: null as string | null, error: firebaseErrorMsg || null, checking: true 
  });

  const [newOrderAlerts, setNewOrderAlerts] = useState<OrderData[]>([]);
  const initialLoadComplete = useRef(false);
  const initialMessagesLoaded = useRef(false); 
  const prevOrdersIds = useRef<string[]>([]);

  const [activeCategory, setActiveCategory] = useState(() => {
    if (typeof window !== 'undefined') {
      try {
        const savedUser = localStorage.getItem('nextcrm_user') || 'admin';
        return localStorage.getItem(`nextcrm_active_category_${savedUser}`) || 'TODOS';
      } catch {}
    }
    return 'TODOS';
  });
  const [orderType, setOrderType] = useState('Local');
  const [clientInfo, setClientInfo] = useState({ phone: '', name: '', address: '', zone: '' });
  const [paymentMethod, setPaymentMethod] = useState('A confirmar');
  const [cashProvided, setCashProvided] = useState(''); 
  const [orderTip, setOrderTip] = useState('0');
  const [orderNotes, setOrderNotes] = useState(''); 
  const [showClientDropdown, setShowClientDropdown] = useState(false);
  const [initialCashInput, setInitialCashInput] = useState('');
  const [initialStockInput, setInitialStockInput] = useState<Record<string, string>>({});
  const [isScheduled, setIsScheduled] = useState(false);
  const [scheduledTime, setScheduledTime] = useState('');

  const [toppingModal, setToppingModal] = useState<{ isOpen: boolean; item: any; selectedToppings: any[]; quantity: number; editingCartId?: string }>({ 
    isOpen: false, item: null, selectedToppings: [], quantity: 1 
  });
  const [editOrderModal, setEditOrderModal] = useState<{ 
    isOpen: boolean; 
    order: OrderData | null; 
    cashReceived: string; 
    tip: string; 
    voucherDelivered: boolean; 
    transferConfirmed: boolean;
    selectedPaymentMethod: string;
  }>({ 
    isOpen: false, order: null, cashReceived: '', tip: '0', voucherDelivered: true, transferConfirmed: true, selectedPaymentMethod: 'Efectivo' 
  });
  const [deliveryShareModal, setDeliveryShareModal] = useState<{ isOpen: boolean; order: OrderData | null }>({ 
    isOpen: false, order: null 
  });
  const [notesModal, setNotesModal] = useState<{ isOpen: boolean; order: OrderData | null; text: string }>({ 
    isOpen: false, order: null, text: '' 
  });
  const [deleteOrderModal, setDeleteOrderModal] = useState<{
    isOpen: boolean;
    order: OrderData | null;
    password: string;
    note: string;
    error: string;
  }>({ isOpen: false, order: null, password: '', note: '', error: '' });
  const navRef = useRef<HTMLDivElement>(null);
  const [editingOrder, setEditingOrder] = useState<OrderData | null>(null);
  const [resolvePendingModal, setResolvePendingModal] = useState<{ isOpen: boolean; pending: OrderData[] }>({ 
    isOpen: false, pending: [] 
  });

  // Modals for editing sales history, closed shifts, products, and cash
  const [editSaleModal, setEditSaleModal] = useState<{
    isOpen: boolean;
    order: OrderData | null;
    paymentMethod: string;
    total: string;
    tip: string;
    notes: string;
    status: string;
  }>({
    isOpen: false,
    order: null,
    paymentMethod: 'Efectivo',
    total: '',
    tip: '0',
    notes: '',
    status: 'Finalizado'
  });

  const [editSessionModal, setEditSessionModal] = useState<{
    isOpen: boolean;
    session: SessionData | null;
    totalSales: string;
    finalCash: string;
    initialCash: string;
    totalTips: string;
    notes: string;
  }>({
    isOpen: false,
    session: null,
    totalSales: '',
    finalCash: '',
    initialCash: '',
    totalTips: '',
    notes: ''
  });

  const [adjustCashModal, setAdjustCashModal] = useState<{
    isOpen: boolean;
    amount: string;
  }>({
    isOpen: false,
    amount: ''
  });

  const [finishedFilter, setFinishedFilter] = useState({ search: '', method: 'TODOS', type: 'TODOS' });
  const [selectedFinishedOrders, setSelectedFinishedOrders] = useState<string[]>([]);
  const [selectedSessionIds, setSelectedSessionIds] = useState<string[]>([]);
  const [menuActiveCategory, setMenuActiveCategory] = useState<string>('TODAS');
  const [dismissedBadges, setDismissedBadges] = useState<Record<string, number>>(() => {
    if (typeof window !== 'undefined') {
      try {
        const saved = localStorage.getItem('elarbol_dismissed_badges');
        return saved ? JSON.parse(saved) : {};
      } catch {
        return {};
      }
    }
    return {};
  });

  useEffect(() => {
    const timer = window.setInterval(() => setCurrentDateTime(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const formattedDate = currentDateTime.toLocaleDateString('es-UY', {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit'
  });

  const formattedTime = currentDateTime.toLocaleTimeString('es-UY', {
    hour: '2-digit',
    minute: '2-digit'
  });

  const markTabBadgeDismissed = (tabId: string, count: number) => {
    setDismissedBadges(prev => {
      const updated = { ...prev, [tabId]: count };
      try {
        localStorage.setItem('elarbol_dismissed_badges', JSON.stringify(updated));
      } catch {}
      return updated;
    });
  };

  // NEXT CRM Security Layers (4-Tier Role-Based Access Control)
  const [currentUser, setCurrentUser] = useState<{
    username: string;
    role: UserRole;
    displayName: string;
  }>(() => {
    if (NEXTCRM_EMBEDDED_DEMO) {
      return { username: 'admin', role: 'admin', displayName: '👑 Dueño / Administrador' };
    }
    if (typeof window !== 'undefined') {
      const savedUser = localStorage.getItem('nextcrm_user') || 'admin';
      const detected = detectRoleFromIdentity(savedUser);
      return {
        username: savedUser,
        role: detected.role,
        displayName: detected.displayName
      };
    }
    return { username: 'admin', role: 'admin', displayName: '👑 Dueño / Administrador' };
  });

  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() => {
    if (NEXTCRM_EMBEDDED_DEMO) return true;
    if (typeof window !== 'undefined') {
      return localStorage.getItem('nextcrm_auth') === 'true';
    }
    return false;
  });

  // Recordar el módulo y la categoría donde quedó cada usuario.
  useEffect(() => {
    if (typeof window === 'undefined' || !isAuthenticated) return;
    try {
      const username = currentUser?.username || localStorage.getItem('nextcrm_user') || 'admin';
      localStorage.setItem(`nextcrm_active_tab_${username}`, activeTab);
    } catch {}
  }, [activeTab, isAuthenticated, currentUser?.username]);

  useEffect(() => {
    if (typeof window === 'undefined' || !isAuthenticated) return;
    try {
      const username = currentUser?.username || localStorage.getItem('nextcrm_user') || 'admin';
      localStorage.setItem(`nextcrm_active_category_${username}`, activeCategory);
    } catch {}
  }, [activeCategory, isAuthenticated, currentUser?.username]);
  const [loginUsername, setLoginUsername] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginError, setLoginError] = useState('');
  const [loginLoading, setLoginLoading] = useState(false);

  // Admin Security Authorization Modal for Restricted Actions
  const [adminAuthModal, setAdminAuthModal] = useState<{
    isOpen: boolean;
    actionName: string;
    onSuccess: (() => void) | null;
  }>({
    isOpen: false,
    actionName: '',
    onSuccess: null
  });
  const [adminAuthPassword, setAdminAuthPassword] = useState('');
  const [adminAuthError, setAdminAuthError] = useState('');

  const requireAdminAuth = (actionName: string, callback: () => void) => {
    if (currentUser.role === 'admin') {
      callback();
    } else {
      setAdminAuthModal({
        isOpen: true,
        actionName,
        onSuccess: callback
      });
      setAdminAuthPassword('');
      setAdminAuthError('');
    }
  };

  // Stock Modals
  const [importExcelModalOpen, setImportExcelModalOpen] = useState(false);
  const [customerObjectionsModalOpen, setCustomerObjectionsModalOpen] = useState(false);
  const [whatsAppParserModalOpen, setWhatsAppParserModalOpen] = useState(false);
  const [newStockItemModal, setNewStockItemModal] = useState(false);
  const [newStockItemForm, setNewStockItemForm] = useState({ name: '', category: 'Pizzas', unit: 'Metros' });
  const [editStockModal, setEditStockModal] = useState<{ isOpen: boolean; item: StockItem | null; form: { name: string; category: string; qty: number } }>({ 
    isOpen: false, item: null, form: { name: '', category: '', qty: 0 } 
  });

  // Client Modals
  const [newClientModal, setNewClientModal] = useState(false);
  const [newClientForm, setNewClientForm] = useState({ name: '', phone: '', address: '', zone: '' });
  const [editingClient, setEditingClient] = useState<ClientData | null>(null);

  // Stock Alerts
  const [dismissedStockAlerts, setDismissedStockAlerts] = useState<string[]>([]);
  const [showStockAlertModal, setShowStockAlertModal] = useState(false);
  const [stockAlertMinimized, setStockAlertMinimized] = useState(false);
  const [nextStockAlertAt, setNextStockAlertAt] = useState<number>(0);
  const [stockAlertClock, setStockAlertClock] = useState(() => Date.now());
  const previousLowStockIdsRef = useRef<Set<string>>(new Set());

  // Theme State: Fixed to 'dark-deluxe' (Black Deluxe)
  const isDarkDeluxe = true;

  const th = useMemo(() => ({
    isDarkDeluxe: true,
    header: 'bg-[#040108] border-b border-purple-500/20',
    logoBorder: 'border-purple-500',
    tabActiveBg: 'bg-[#0e061d]',
    tabActiveText: 'text-purple-300',
    tabActiveBorder: 'border-purple-500',
    priceText: 'text-purple-300',
    cardBorderHover: 'hover:border-purple-500',
    btnBg: 'bg-purple-600 hover:bg-purple-500 text-white',
    btnBgHover: 'hover:bg-purple-500',
    accentBgHover: 'group-hover:bg-purple-500/10',
    ringPrimary: 'focus:border-purple-500',
  }), []);

  const handleApplyVoiceOrder = (parsed: ParsedVoiceOrder, autoSubmit = false) => {
    if (parsed.items && parsed.items.length > 0) {
      setCart(prev => [...prev, ...parsed.items]);
    }
    if (parsed.destination) {
      setOrderType(parsed.destination);
    }
    if (parsed.paymentMethod) {
      setPaymentMethod(parsed.paymentMethod);
    }
    if (parsed.cashProvided) {
      setCashProvided(String(parsed.cashProvided));
    }
    if (parsed.client) {
      setClientInfo(prev => ({
        name: parsed.client?.name || prev.name,
        phone: parsed.client?.phone || prev.phone,
        address: parsed.client?.address || prev.address,
        zone: parsed.client?.zone || prev.zone,
        tableNumber: parsed.client?.tableNumber || prev.tableNumber,
        assignedWaiter: parsed.client?.assignedWaiter || prev.assignedWaiter
      }));
    }
    if (parsed.notes) {
      setOrderNotes(prev => prev ? `${prev}, ${parsed.notes}` : (parsed.notes || ''));
    }
    setActiveTab('pos');

    if (autoSubmit) {
      handleCheckout(false);
      return;
    }

    // Smart step progression:
    // If only items were added, keep in Step 1 (Menú) so user sees products added.
    // If destination or client were specified, move to Step 2 (Destino).
    if (parsed.client?.name || parsed.client?.address || (parsed.destination && parsed.destination !== 'Local')) {
      setPosStep(2);
    } else {
      setPosStep(1);
    }
    showMessage(`¡Pedido de WhatsApp agregado con éxito! (${parsed.items.length} productos)`, 'success');
  };

  const [menu, setMenu] = useState<Record<string, MenuItem[]>>(DEFAULT_MENU);

  // Gustos visibles: mezcla los gustos guardados con los gustos base para que
  // nunca desaparezcan de la selección aunque Firestore venga vacío/incompleto.
  const visibleGustos = useMemo(() => {
    const current = menu.gustos || [];
    const merged = [...current];
    const seen = new Set(
      current.map((it: MenuItem) => normalizePrintedMenuName(it.name || ''))
    );

    (DEFAULT_TOPPINGS || []).forEach((it: MenuItem) => {
      const key = normalizePrintedMenuName(it.name || '');
      if (!seen.has(key)) {
        merged.push(it);
        seen.add(key);
      }
    });

    return merged;
  }, [menu.gustos]);
  const [editProductModal, setEditProductModal] = useState<{ 
    isOpen: boolean; 
    category: string; 
    item: MenuItem | null; 
    name: string; 
    desc: string; 
    price: string; 
    isPortion: boolean; 
    isMeter: boolean; 
    hasToppings: boolean; 
    maxToppings: number; 
  }>({ 
    isOpen: false, 
    category: '', 
    item: null, 
    name: '', 
    desc: '', 
    price: '', 
    isPortion: false, 
    isMeter: false, 
    hasToppings: false, 
    maxToppings: 4 
  });
  const [newProductModal, setNewProductModal] = useState(false);
  const [newProductForm, setNewProductForm] = useState({ 
    category: 'pizzas', name: '', desc: '', price: '', isPortion: false, isMeter: false, hasToppings: false, maxToppings: 0 
  });

  const showMessage = (msg: string, type = 'success') => { 
    setUiMessage({ text: msg, type }); 
    setTimeout(() => setUiMessage(null), 3500); 
  };

  const adminAuditAlerts = useMemo(
    () => auditLogs.filter(log =>
      currentUser.role === 'admin' &&
      !!log.requiresAdminReview &&
      Number(log.createdAt || 0) > auditLastSeen
    ),
    [auditLogs, auditLastSeen, currentUser.role]
  );

  const markAuditSeen = () => {
    const latest = auditLogs.reduce(
      (max, log) => Math.max(max, Number(log.createdAt || 0)),
      Date.now()
    );
    setAuditLastSeen(latest);
    try { localStorage.setItem('elarbol_audit_last_seen', String(latest)); } catch {}
  };

  const writeOrderAudit = async (
    action: string,
    order: OrderData,
    details: Record<string, any> = {},
    requiresAdminReview = currentUser.role === 'cajero' || currentUser.role === 'mozo'
  ) => {
    if (!db) return;
    try {
      await addDoc(collection(db, 'artifacts', appId, 'public', 'data', 'audit_logs'), {
        action,
        orderId: order.id,
        orderFirestoreId: order.firestoreId,
        actorUsername: currentUser.username,
        actorDisplayName: currentUser.displayName,
        actorRole: currentUser.role,
        requiresAdminReview,
        details,
        createdAt: Date.now()
      });
    } catch (e) {
      console.error('No se pudo guardar auditoría del pedido:', e);
    }
  };

  const getTicketCode = (order: Pick<OrderData, 'id' | 'type'>) => {
    const normalizedType = String(order.type || 'Local').trim().toLowerCase();
    const prefix = ['mesa', 'salon', 'salón', 'mesas'].includes(normalizedType)
      ? 'M'
      : ['envío', 'envio', 'delivery'].includes(normalizedType)
      ? 'D'
      : ['web', 'pedido web'].includes(normalizedType)
      ? 'W'
      : 'L';
    return `${prefix}-${String(order.id || '').replace(/^#/, '')}`;
  };

  const CARD_PROCESSING_RATES: Record<string, number> = {
    'Débito': 0.0225,
    'Crédito': 0.0599
  };

  const getPaymentProcessorNet = (method: string, amount: number) => {
    const safeAmount = Math.max(0, Number(amount) || 0);
    const rate = CARD_PROCESSING_RATES[String(method || '').trim()] || 0;
    const feeAmount = Math.round((safeAmount * rate) * 100) / 100;
    const netAmount = Math.round((safeAmount - feeAmount) * 100) / 100;
    return {
      rate,
      ratePercent: Math.round(rate * 10000) / 100,
      feeAmount,
      netAmount,
      provider: rate > 0 ? 'Mercado Pago / Handy' : null
    };
  };

  const handleReprintOrderTicket = async (order: OrderData) => {
    printOrderTicket(order);
    await writeOrderAudit('TICKET_REIMPRESO', order, {
      type: order.type,
      status: order.status,
      total: order.total,
      ticketCode: getTicketCode(order),
      sessionId: register.sessionId || null
    }, currentUser.role === 'cajero' || currentUser.role === 'mozo');
    showMessage(`Ticket ${getTicketCode(order)} reimpreso y registrado`, 'success');
  };

  const requestDeleteOrder = async (order: OrderData) => {
    // El administrador borra directamente (con confirmación visual), sin clave.
    if (currentUser.role === 'admin') {
      if (!window.confirm(`¿Eliminar definitivamente la comanda #${order.id}? Esta acción quedará registrada en Auditoría.`)) return;
      try {
        await deleteDoc(doc(db, 'artifacts', appId, 'public', 'data', 'orders', order.firestoreId));
        await writeOrderAudit('PEDIDO_BORRADO_ADMIN', order, {
          status: order.status,
          type: order.type,
          total: order.total,
          deletionRequestNote: (order as any).deletionRequestNote || ''
        }, false);
        showMessage(`Comanda #${order.id} eliminada por Administrador`, 'success');
      } catch (e: any) {
        showMessage(e?.message || 'No se pudo eliminar el pedido', 'error');
      }
      return;
    }

    // Cajera puede eliminar directamente con confirmación; el borrado genera alerta persistente para el admin.
    // Moza mantiene el flujo de solicitud de borrado.
    if (currentUser.role === 'cajero' || currentUser.role === 'mozo') {
      setDeleteOrderModal({ isOpen: true, order, password: '', note: '', error: '' });
      return;
    }

    showMessage('No tenés permiso para eliminar o solicitar el borrado de esta comanda', 'error');
  };

  const confirmDeleteOrder = async () => {
    const order = deleteOrderModal.order;
    if (!order) return;

    // La cajera confirma el borrado desde el botón. La moza mantiene confirmación escrita para enviar una solicitud.
    if (currentUser.role !== 'cajero' && deleteOrderModal.password.trim() !== 'aceptado') {
      setDeleteOrderModal(prev => ({
        ...prev,
        error: 'Escribí aceptado en minúscula para enviar la solicitud'
      }));
      return;
    }

    try {
      const requester = currentUser.displayName || (currentUser.role === 'cajero' ? 'Cajera' : 'Moza');
      const note = deleteOrderModal.note.trim();

      if (currentUser.role === 'cajero') {
        await deleteDoc(doc(db, 'artifacts', appId, 'public', 'data', 'orders', order.firestoreId));

        await writeOrderAudit('PEDIDO_BORRADO_CAJERA', order, {
          status: order.status,
          type: order.type,
          total: order.total,
          note,
          deletedBy: requester,
          deletedAt: Date.now(),
          alertAdmin: true
        }, true);

        setDeleteOrderModal({ isOpen: false, order: null, password: '', note: '', error: '' });
        showMessage(`Comanda #${order.id} eliminada. El administrador recibió la alerta.`, 'success');
        return;
      }

      await updateDoc(doc(db, 'artifacts', appId, 'public', 'data', 'orders', order.firestoreId), {
        deletionRequested: true,
        deletionRequestNote: note,
        deletionRequestedAt: Date.now(),
        deletionRequestedBy: requester
      });

      await writeOrderAudit('SOLICITUD_BORRADO_PEDIDO', order, {
        status: order.status,
        type: order.type,
        total: order.total,
        note,
        pendingAdminDeletion: true
      }, true);

      setDeleteOrderModal({ isOpen: false, order: null, password: '', note: '', error: '' });
      showMessage(`Solicitud de borrado de la comanda #${order.id} enviada al administrador`, 'success');
    } catch (e: any) {
      setDeleteOrderModal(prev => ({
        ...prev,
        error: e?.message || (currentUser.role === 'cajero'
          ? 'No se pudo eliminar el pedido'
          : 'No se pudo enviar la solicitud de borrado')
      }));
    }
  };

  useEffect(() => {
    if (!auth) { 
      setFirebaseStatus({ connected: false, uid: null, error: "Firebase no inicializado.", checking: false }); 
      return; 
    }
    const initAuth = async () => {
      try { 
        setFirebaseStatus(prev => ({ ...prev, checking: true, error: null }));
        let credential;
        if (typeof window !== 'undefined' && window.__initial_auth_token) { 
          credential = await signInWithCustomToken(auth, window.__initial_auth_token); 
        } else { 
          credential = await signInAnonymously(auth); 
        }
        setFirebaseStatus({ connected: true, uid: credential.user.uid, error: null, checking: false });
      } catch (e: any) { 
        setFirebaseStatus({ connected: false, uid: null, error: `Login Error: ${e.message}`, checking: false }); 
      }
    };
    initAuth();
    const unsubscribe = onAuthStateChanged(auth, setUser);
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    if (!db) return;

    setFirebaseStatus(prev => ({ ...prev, checking: true }));
    setTimeout(() => setFirebaseStatus(prev => ({ ...prev, checking: false })), 800);

    const unsubClients = onSnapshot(collection(db, 'artifacts', appId, 'public', 'data', 'clients'), (s) => {
      setClients(s.docs.map(d => ({ ...(d.data() as any), firestoreId: d.id })));
    }, console.error);

    // Stock Items listener
    const unsubStock = onSnapshot(collection(db, 'artifacts', appId, 'public', 'data', 'stockItems'), (s) => {
      const items = s.docs.map(d => ({ ...(d.data() as any), firestoreId: d.id }));
      setStockItems(items);
    }, console.error);

    const unsubMenuShortages = onSnapshot(doc(db, 'artifacts', appId, 'public', 'data', 'config', 'menu_shortages'), (snap) => {
      const data = snap.exists() ? (snap.data()?.data || []) : [];
      setMenuShortages(Array.isArray(data) ? data : []);
    }, console.error);

    const unsubOrders = onSnapshot(collection(db, 'artifacts', appId, 'public', 'data', 'orders'), (s) => {
      setFirebaseStatus(prev => ({ ...prev, connected: true, error: null, checking: false }));
      const fetchedOrders = s.docs.map(d => ({ ...(d.data() as any), firestoreId: d.id })).sort((a,b) => b.createdAt - a.createdAt);
      if (initialLoadComplete.current) {
         const newOnes = fetchedOrders.filter(o => {
             if (prevOrdersIds.current.includes(o.firestoreId)) return false;
             if (o.status === 'Finalizado' || o.isArchived) return false;
             const isWeb = ['web', 'pedido web'].includes(String(o.type || '').toLowerCase());
             if (o.status === 'Pendiente' && !isWeb) return false;
             return true;
         });
         if (newOnes.length > 0) {
             setNewOrderAlerts(prev => { 
               const existingIds = prev.map(p => p.firestoreId); 
               const trulyNew = newOnes.filter(n => !existingIds.includes(n.firestoreId)); 
               return [...prev, ...trulyNew]; 
             });
         }
      } else { initialLoadComplete.current = true; }
      prevOrdersIds.current = fetchedOrders.map(o => o.firestoreId);
      setOrders(fetchedOrders);
    }, (err) => {
      console.error("Error escuchando pedidos Firestore:", err);
      setFirebaseStatus(prev => ({ ...prev, connected: false, error: "No se pudieron actualizar los pedidos en tiempo real.", checking: false }));
    });

    const unsubReg = onSnapshot(doc(db, 'artifacts', appId, 'public', 'data', 'config', 'register'), (s) => {
      if (s.exists()) {
          setRegister({ ...(s.data() as any), isLoaded: true });
      }
      else setRegister({ isOpen: false, initialCash: 0, currentCash: 0, sessionId: null, isLoaded: true, currentStock: {}, initialStock: {} });
    }, console.error);

    const unsubSessions = onSnapshot(collection(db, 'artifacts', appId, 'public', 'data', 'sessions'), (s) => {
      setSessions(s.docs.map(d => ({ ...(d.data() as any), firestoreId: d.id })).sort((a,b) => b.closedAt - a.closedAt));
    }, console.error);

    const unsubMenu = onSnapshot(doc(db, 'artifacts', appId, 'public', 'data', 'config', 'menu'), (s) => {
      if (s.exists() && s.data().data !== undefined) {
        const raw = s.data().data || {};
        const cleaned: Record<string, MenuItem[]> = {};

        Object.keys(raw).forEach(cat => {
          const canonicalCat = canonicalMenuCategory(cat);
          const list = raw[cat] || [];
          if (!cleaned[canonicalCat]) cleaned[canonicalCat] = [];

          const seen = new Set(
            cleaned[canonicalCat].map((it: MenuItem) =>
              (it.name || '').trim().toLowerCase()
            )
          );

          list.forEach((it: MenuItem) => {
            const nameNorm = (it.name || '').trim().toLowerCase();
            if (!nameNorm || seen.has(nameNorm)) return;
            seen.add(nameNorm);
            cleaned[canonicalCat].push(applyPrintedMenuPrice(it));
          });
        });

        if (!cleaned.promos || cleaned.promos.length === 0) {
          cleaned.promos = DEFAULT_MENU.promos || [];
        }
        if (!cleaned.fritas) cleaned.fritas = [];
        if (!cleaned.bebidas) cleaned.bebidas = [];
        if (!cleaned.milanesas) cleaned.milanesas = [];

        let menuNeedsPersistence = false;

        // Recuperación puntual de gustos borrados accidentalmente:
        // conserva cualquier gusto actual/personalizado y repone sólo los gustos base faltantes.
        const currentGustos = cleaned.gustos || [];
        const normalizedCurrentGustos = new Set(
          currentGustos.map((it: MenuItem) => normalizePrintedMenuName(it.name || ''))
        );
        const missingDefaultGustos = (DEFAULT_MENU.gustos || []).filter(
          (it: MenuItem) => !normalizedCurrentGustos.has(normalizePrintedMenuName(it.name || ''))
        );

        if (missingDefaultGustos.length > 0) {
          cleaned.gustos = [...currentGustos, ...missingDefaultGustos];
          menuNeedsPersistence = true;
        } else if (!cleaned.gustos) {
          cleaned.gustos = [];
        }

        // Productos solicitados: actualiza si ya existen y agrega sólo si faltan.
        const ensureMenuProduct = (
          category: string,
          product: MenuItem,
          aliases: string[]
        ) => {
          const list = cleaned[category] || [];
          const normalizedAliases = aliases.map(normalizePrintedMenuName);
          const index = list.findIndex(it => {
            const n = normalizePrintedMenuName(it.name || '');
            return normalizedAliases.some(alias => n === alias || n.includes(alias));
          });

          if (index >= 0) {
            const current = list[index];
            if (current.name !== product.name || Number(current.price) !== Number(product.price)) {
              list[index] = { ...current, name: product.name, price: product.price };
              menuNeedsPersistence = true;
            }
          } else {
            list.push(product);
            menuNeedsPersistence = true;
          }

          cleaned[category] = list;
        };

        ensureMenuProduct(
          'bebidas',
          { id: 'b5', name: 'Cerveza Patricia', price: 270 },
          ['cerveza patricia', 'patricia']
        );
        ensureMenuProduct(
          'fritas',
          { id: 'fr1', name: 'Papas Fritas chica', price: 180 },
          ['papas fritas chica', 'papas fritas chicas', 'papas chica']
        );
        ensureMenuProduct(
          'fritas',
          { id: 'fr2', name: 'Papas Fritas grande', price: 230 },
          ['papas fritas grande', 'papas fritas grandes', 'papas grande']
        );
        ensureMenuProduct(
          'fritas',
          { id: 'fr3', name: 'Papas Fritas con cheddar y bacon', price: 350 },
          ['papas fritas con cheddar y bacon', 'papas fritas cheddar y bacon', 'papas cheddar bacon']
        );

        if (menuNeedsPersistence) {
          const rawWithRequestedMenuUpdates = {
            ...raw,
            gustos: cleaned.gustos,
            fritas: cleaned.fritas,
            bebidas: cleaned.bebidas
          };
          setDoc(
            doc(db, 'artifacts', appId, 'public', 'data', 'config', 'menu'),
            { data: rawWithRequestedMenuUpdates }
          ).catch(err => console.error('No se pudieron guardar los productos solicitados:', err));
        }

        setMenu(cleaned);
      } else {
        setMenu(DEFAULT_MENU);
      }
    }, console.error);

    // DGI Config Listener
    const unsubDgiConfig = onSnapshot(doc(db, 'artifacts', appId, 'public', 'data', 'config', 'dgi'), (s) => {
      if (s.exists()) {
        setDgiConfig(s.data() as DgiConfig);
      } else {
        setDgiConfig(DEFAULT_DGI_CONFIG);
      }
    }, console.error);

    // DGI CFE Documents Listener
    const unsubCfeDocs = onSnapshot(collection(db, 'artifacts', appId, 'public', 'data', 'cfe_documents'), (s) => {
      const docs = s.docs.map(d => ({ ...(d.data() as any), firestoreId: d.id })).sort((a, b) => b.issuedAt - a.issuedAt);
      setCfeDocuments(docs);
    }, console.error);

    // Support Tickets Listener
    const unsubTickets = onSnapshot(collection(db, 'artifacts', appId, 'public', 'data', 'support_tickets'), (s) => {
      const tix = s.docs.map(d => ({ ...(d.data() as any), firestoreId: d.id })).sort((a, b) => b.createdAt - a.createdAt);
      setSupportTickets(tix);
    }, console.error);

    const unsubAudit = onSnapshot(collection(db, 'artifacts', appId, 'public', 'data', 'audit_logs'), (snap) => {
      const logs = snap.docs
        .map(d => ({ ...(d.data() as any), firestoreId: d.id }))
        .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
      setAuditLogs(logs);
    }, console.error);

    return () => { 
      unsubOrders(); 
      unsubClients(); 
      unsubReg(); 
      unsubSessions(); 
      unsubMenu(); 
      unsubStock();
      unsubMenuShortages();
      unsubDgiConfig();
      unsubCfeDocs();
      unsubTickets();
      unsubAudit();
    };
  }, [forceReconnect]);

  const getItemUnit = (item: StockItem): string => {
    const name = (item.name || '').toLowerCase();
    const cat = (item.category || '').toLowerCase();

    // Fainá siempre se controla por porciones, incluso si un registro viejo
    // quedó guardado erróneamente como "Unidades".
    if (name.includes('fainá') || name.includes('faina') || cat.includes('fainá') || cat.includes('faina')) {
      return 'Porciones';
    }

    if (item.unit) return item.unit;

    if (name.includes('pizza') || name.includes('figaza') || cat.includes('pizza') || cat.includes('figaza')) {
      if (name.includes('pizzeta') || cat.includes('pizzeta')) return 'Unidades';
      return 'Metros';
    }
    return 'Unidades';
  };

  const getItemUnitSymbol = (item: StockItem): string => {
    const unit = getItemUnit(item);
    if (unit === 'Metros') return 'm';
    if (unit === 'Porciones') return 'porciones';
    return 'u';
  };

  // Normaliza los registros antiguos de Fainá para que Firestore también
  // los guarde explícitamente como "Porciones".
  useEffect(() => {
    if (!db || stockItems.length === 0) return;

    const pending = stockItems.filter(item => {
      const name = (item.name || '').toLowerCase();
      const cat = (item.category || '').toLowerCase();
      const isFaina =
        name.includes('fainá') ||
        name.includes('faina') ||
        cat.includes('fainá') ||
        cat.includes('faina');
      return isFaina && item.unit !== 'Porciones';
    });

    if (pending.length === 0) return;

    Promise.all(
      pending.map(item =>
        updateDoc(
          doc(db, 'artifacts', appId, 'public', 'data', 'stockItems', item.firestoreId),
          { unit: 'Porciones' }
        )
      )
    ).catch(error => {
      console.error('No se pudo normalizar Fainá a porciones:', error);
    });
  }, [stockItems]);

  const STOCK_LOW_THRESHOLD = 10;
  const STOCK_ALERT_REPEAT_MS = 10 * 60 * 1000;

  const lowStockAlerts = useMemo(() => {
    if (!register.isOpen) return [];
    return stockItems
      .map(item => ({
        ...item,
        currentQty: Number(register.currentStock?.[item.firestoreId] ?? 0),
        alertThreshold: STOCK_LOW_THRESHOLD
      }))
      .filter(item => item.currentQty <= item.alertThreshold);
  }, [stockItems, register.currentStock, register.isOpen]);

  useEffect(() => {
    const timer = window.setInterval(() => setStockAlertClock(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const currentIds = new Set(lowStockAlerts.map(item => item.firestoreId));
    const hasNewLowStock = lowStockAlerts.some(item => !previousLowStockIdsRef.current.has(item.firestoreId));

    if (lowStockAlerts.length === 0) {
      setShowStockAlertModal(false);
      setStockAlertMinimized(false);
      setNextStockAlertAt(0);
      setDismissedStockAlerts([]);
      previousLowStockIdsRef.current = currentIds;
      return;
    }

    if (hasNewLowStock || nextStockAlertAt === 0) {
      setShowStockAlertModal(true);
      setStockAlertMinimized(false);
      setNextStockAlertAt(Date.now() + STOCK_ALERT_REPEAT_MS);
    } else if (!showStockAlertModal && stockAlertClock >= nextStockAlertAt) {
      setShowStockAlertModal(true);
      setStockAlertMinimized(false);
      setNextStockAlertAt(Date.now() + STOCK_ALERT_REPEAT_MS);
    }

    previousLowStockIdsRef.current = currentIds;
  }, [lowStockAlerts, stockAlertClock, nextStockAlertAt, showStockAlertModal]);

  const snoozeStockAlert = (minimize = false) => {
    setShowStockAlertModal(false);
    setStockAlertMinimized(minimize);
    setDismissedStockAlerts(lowStockAlerts.map(item => item.firestoreId));
    setNextStockAlertAt(Date.now() + STOCK_ALERT_REPEAT_MS);
  };

  const openStockAlert = () => {
    setStockAlertMinimized(false);
    setShowStockAlertModal(true);
  };

  const scheduledReminderSeen = useRef<Set<string>>(new Set());
  useEffect(() => {
    const checkScheduledOrders = () => {
      const now = Date.now();

      orders.forEach(order => {
        if (!order.isScheduled || !order.scheduledTime) return;
        if (order.isArchived || ['Finalizado', 'Cancelado'].includes(order.status)) return;

        const diff = order.scheduledTime - now;
        const key = order.firestoreId || order.id;

        if (diff > 0 && diff <= 15 * 60 * 1000 && !scheduledReminderSeen.current.has(key)) {
          scheduledReminderSeen.current.add(key);
          const when = new Date(order.scheduledTime).toLocaleTimeString('es-UY', { hour: '2-digit', minute: '2-digit' });
          const mins = Math.max(1, Math.ceil(diff / 60000));
          showMessage(`⏰ PEDIDO PROGRAMADO #${order.id} • ${when} • faltan ${mins} min`, "error");

          try {
            const AudioCtx = (window as any).AudioContext || (window as any).webkitAudioContext;
            if (AudioCtx) {
              const ctx = new AudioCtx();
              const osc = ctx.createOscillator();
              const gain = ctx.createGain();
              osc.connect(gain);
              gain.connect(ctx.destination);
              osc.frequency.value = 880;
              gain.gain.value = 0.08;
              osc.start();
              osc.stop(ctx.currentTime + 0.25);
            }
          } catch {}
        }
      });
    };

    checkScheduledOrders();
    const timer = window.setInterval(checkScheduledOrders, 30000);
    return () => window.clearInterval(timer);
  }, [orders]);

  const allClients = useMemo(() => {
    const clientList: ClientData[] = []; 
    const seenPhones = new Set<string>(); 
    const seenNames = new Set<string>();
    const persistentClients = [...clients].sort((a, b) => {
      const score = (client: ClientData) =>
        (String(client.phone || '').trim() ? 4 : 0) +
        (String(client.address || '').trim() ? 3 : 0) +
        (String(client.zone || '').trim() ? 2 : 0) +
        (String(client.name || '').trim() ? 1 : 0);
      return score(b) - score(a);
    });

    persistentClients.forEach(client => {
      const cleanPhone = String(client.phone || '').trim().replace(/\D/g, '');
      const cleanName = String(client.name || '').trim().toLowerCase();
      const duplicatePhone = cleanPhone !== '' && seenPhones.has(cleanPhone);
      const duplicateName = cleanName !== '' && cleanName !== 'sin nombre' && seenNames.has(cleanName);

      if (duplicatePhone || duplicateName) return;

      clientList.push(client);
      if (cleanPhone) seenPhones.add(cleanPhone);
      if (cleanName && cleanName !== 'sin nombre') seenNames.add(cleanName);
    });
    orders.forEach(o => {
        if (!o.client) return;
        const rawName = String(o.client.name || '').trim(); 
        const rawPhone = String(o.client.phone || '').trim();
        if (rawName === '' && rawPhone === '') return;
        if (rawName.toLowerCase() === 'sin nombre' && (rawPhone === 'N/A' || rawPhone === '')) return;
        if (rawName.toLowerCase() === 'general' && (rawPhone === 'N/A' || rawPhone === '')) return;
        if (rawName.toLowerCase().startsWith('mesa ')) return; 
        const cleanPhone = rawPhone.replace(/\D/g, ''); 
        const cleanName = rawName.toLowerCase();
        const matchPhone = cleanPhone !== '' && seenPhones.has(cleanPhone);
        const matchName = cleanName !== '' && cleanName !== 'sin nombre' && seenNames.has(cleanName);
        if (!matchPhone && !matchName) {
            clientList.push({ 
              firestoreId: `virtual-${o.id}-${Math.random()}`, 
              name: rawName || 'Sin Nombre', 
              phone: rawPhone === 'N/A' ? '' : rawPhone, 
              address: o.client.address || '', 
              zone: o.client.zone || '', 
              isVirtual: true 
            });
            if (cleanPhone) seenPhones.add(cleanPhone); 
            if (cleanName && cleanName !== 'sin nombre') seenNames.add(cleanName);
        }
    });
    return clientList.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  }, [clients, orders]);

  // Recupera automáticamente contactos que siguen presentes en pedidos históricos
  // pero faltan de la colección permanente de clientes.
  useEffect(() => {
    if (!db || orders.length === 0) return;

    const missing = allClients.filter(client => client.isVirtual);
    if (missing.length === 0) {
      clientRecoverySignatureRef.current = '';
      return;
    }

    const normalizePhone = (value: string = '') => String(value || '').replace(/\D/g, '');
    const normalizeName = (value: string = '') => String(value || '').trim().toLowerCase();

    const signature = missing
      .map(client => `${normalizePhone(client.phone || '')}|${normalizeName(client.name || '')}`)
      .sort()
      .join('::');

    if (!signature || clientRecoverySignatureRef.current === signature) return;
    clientRecoverySignatureRef.current = signature;

    let cancelled = false;

    const restoreMissingClients = async () => {
      try {
        const clientsCol = collection(db, 'artifacts', appId, 'public', 'data', 'clients');
        let restored = 0;

        for (const client of missing) {
          if (cancelled) return;

          const cleanPhone = normalizePhone(client.phone || '');
          const cleanName = normalizeName(client.name || '');

          const alreadyExists = clients.some(existing => {
            const existingPhone = normalizePhone(existing.phone || '');
            const existingName = normalizeName(existing.name || '');
            return (cleanPhone && existingPhone === cleanPhone) ||
              (cleanName && cleanName !== 'sin nombre' && existingName === cleanName);
          });

          if (alreadyExists) continue;

          await addDoc(clientsCol, {
            name: client.name || 'Sin Nombre',
            phone: client.phone || '',
            address: client.address || '',
            zone: client.zone || '',
            recoveredFromHistory: true,
            recoveredAt: Date.now(),
            createdAt: Date.now()
          });
          restored++;
        }

        if (!cancelled && restored > 0) {
          showMessage(`Se recuperaron ${restored} cliente${restored === 1 ? '' : 's'} desde el historial.`, 'success');
        }
      } catch (error) {
        console.error('No se pudieron recuperar clientes históricos:', error);
        clientRecoverySignatureRef.current = '';
      }
    };

    restoreMissingClients();
    return () => { cancelled = true; };
  }, [allClients, clients, orders, db, appId]);

  const matchingClients = useMemo(() => {
    const q = (clientInfo.name + ' ' + clientInfo.phone + ' ' + clientInfo.address).toLowerCase().trim();
    if (!q) return [];
    return allClients.filter(c => {
      const name = (c.name || '').toLowerCase();
      const phone = (c.phone || '').toLowerCase();
      const address = (c.address || '').toLowerCase();
      return name.includes(q) || phone.includes(q) || address.includes(q);
    }).slice(0, 6);
  }, [allClients, clientInfo.name, clientInfo.phone, clientInfo.address]);

  const allMenuItems = useMemo(() => { 
    let items: MenuItem[] = []; 
    Object.keys(menu).forEach(cat => { if (cat.toLowerCase() !== 'gustos') items = [...items, ...menu[cat]]; }); 
    return items; 
  }, [menu]);

  const globalSearchResults = useMemo(() => {
    const q = globalSearch.trim().toLowerCase();
    if (!q) return { products: [] as { item: MenuItem; category: string }[], orders: [] as OrderData[] };

    const products = Object.entries(menu)
      .flatMap(([category, items]) => (items || []).map(item => ({ item, category })))
      .filter(({ item, category }) => {
        const haystack = [
          item.name,
          item.desc || '',
          category,
          String(item.price || '')
        ].join(' ').toLowerCase();
        return haystack.includes(q);
      })
      .slice(0, 8);

    const matchingOrders = orders
      .filter(order => {
        const itemText = (order.items || []).map(i => i.name).join(' ');
        const haystack = [
          order.id,
          order.reference || '',
          order.type || '',
          order.status || '',
          order.paymentMethod || '',
          order.client?.name || '',
          order.client?.phone || '',
          order.client?.address || '',
          String(order.tableNumber || order.client?.tableNumber || ''),
          itemText
        ].join(' ').toLowerCase();
        return haystack.includes(q);
      })
      .slice(0, 8);

    return { products, orders: matchingOrders };
  }, [globalSearch, menu, orders]);

  const reportData = useMemo(() => {
    const currentOrders = orders.filter(o => !o.isArchived); 
    const sType = (t: string) => String(t || '').trim().toLowerCase(); 
    
    const stats = { 
        totalSales: 0, 
        totalTips: 0, 
        methods: { Efectivo: 0, Débito: 0, Crédito: 0, Transferencia: 0, 'A confirmar': 0 } as Record<string, number>,
        paymentFees: { Débito: 0, Crédito: 0 } as Record<string, number>,
        paymentNet: { Débito: 0, Crédito: 0 } as Record<string, number>,
        totalProcessorFees: 0,
        totalNetReceipts: 0,
        itemsSold: {} as Record<string, { qty: number; revenue: number }>, 
        physicalTotals: { metrosPizza: 0, porcionesPizza: 0, pizzetas: 0, fainas: 0, sandwiches: 0 }, 
        delivery: currentOrders.filter(o => o.status === 'Listo' && ['envío', 'envio', 'delivery'].includes(sType(o.type))), 
        mostrador: currentOrders.filter(o => o.status === 'Listo' && ['local', 'mostrador', 'retiro'].includes(sType(o.type))), 
        mesas: currentOrders.filter(o => o.status === 'Listo' && ['mesa', 'salon', 'salón', 'mesas'].includes(sType(o.type))), 
        web: currentOrders.filter(o => o.status === 'Pendiente' && ['web', 'pedido web'].includes(sType(o.type))), 
        finishedTotal: currentOrders.filter(o => o.status === 'Finalizado').length, 
        kitchenTotal: currentOrders.filter(o => o.status === 'Preparando').length 
    };
    
    currentOrders.filter(o => o.isPaid && o.status !== 'Cancelado').forEach(o => {
      stats.totalSales += (o.total || 0); 
      stats.totalTips += (o.tip || 0);
      const method = o.paymentMethod || 'Efectivo';
      const grossPaid = (o.total || 0) + (o.tip || 0);
      stats.methods[method] = (stats.methods[method] || 0) + grossPaid;

      const processor = getPaymentProcessorNet(method, grossPaid);
      if (processor.rate > 0) {
        stats.paymentFees[method] = (stats.paymentFees[method] || 0) + processor.feeAmount;
        stats.paymentNet[method] = (stats.paymentNet[method] || 0) + processor.netAmount;
      }
      stats.totalProcessorFees += processor.feeAmount;
      stats.totalNetReceipts += processor.netAmount;
      
      if (o.items && Array.isArray(o.items)) {
          o.items.forEach(it => {
             const itemName = it.name || 'Desconocido'; 
             const qty = it.quantity || 1; 
             const revenue = Math.round((it.finalPrice || 0) * qty);
             
             if (!stats.itemsSold[itemName]) stats.itemsSold[itemName] = { qty: 0, revenue: 0 };
             stats.itemsSold[itemName].qty += qty; 
             stats.itemsSold[itemName].revenue += revenue;
             
             const nameLower = itemName.toLowerCase();
             if (nameLower.includes('1 metro muzzarella + 2 fainás')) {
                 stats.physicalTotals.metrosPizza += (1 * qty);
                 stats.physicalTotals.fainas += (2 * qty);
             } else if (nameLower.includes('1/2 metro')) {
                 stats.physicalTotals.metrosPizza += (0.5 * qty);
             } else if (nameLower.includes('x metro') || nameLower.includes('1 metro')) {
                 stats.physicalTotals.metrosPizza += (1 * qty);
             } else if (nameLower.includes('porción') || nameLower.includes('porcion')) {
                 stats.physicalTotals.porcionesPizza += (1 * qty);
             } else if (nameLower.includes('fainá') || nameLower.includes('faina')) {
                 stats.physicalTotals.fainas += (1 * qty);
             } else if (nameLower.includes('pizzeta')) {
                 stats.physicalTotals.pizzetas += (1 * qty);
             } else if (nameLower.includes('sándwich') || nameLower.includes('sandwich')) {
                 stats.physicalTotals.sandwiches += (1 * qty);
             }
          });
      }
    });
    if(stats.methods['A confirmar'] === 0) delete stats.methods['A confirmar'];
    return stats;
  }, [orders]);

  const ticketControlEvents = useMemo(() => {
    const shiftStart = Number(register.openedAt || 0);
    const trackedActions = new Set([
      'TICKET_REIMPRESO',
      'PEDIDO_EDITADO',
      'PEDIDO_EDITADO_DESDE_FINALIZADOS'
    ]);

    return auditLogs
      .filter(log => trackedActions.has(String(log.action || '')))
      .filter(log => !shiftStart || Number(log.createdAt || 0) >= shiftStart)
      .map(log => {
        const details = log.details || {};
        const order = orders.find(o =>
          o.firestoreId === log.orderFirestoreId ||
          String(o.id) === String(log.orderId)
        );
        const type = details.type || order?.type || 'Local';
        const ticketCode = details.ticketCode || getTicketCode({ id: log.orderId, type } as any);
        return {
          ...log,
          type,
          ticketCode,
          isReprint: log.action === 'TICKET_REIMPRESO',
          isEdit: log.action === 'PEDIDO_EDITADO' || log.action === 'PEDIDO_EDITADO_DESDE_FINALIZADOS'
        };
      })
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
  }, [auditLogs, orders, register.openedAt]);

  const badges = useMemo(() => ({ 
    kitchen: reportData.kitchenTotal,
    ready: reportData.mostrador.length + reportData.mesas.length + reportData.delivery.length,
    mostrador: reportData.mostrador.length, 
    mesas: reportData.mesas.length, 
    delivery: reportData.delivery.length, 
    web: reportData.web.length, 
    finished: reportData.finishedTotal, 
    stock: lowStockAlerts.length 
  }), [reportData, lowStockAlerts.length]);

  // Auto-dismiss active tab badge and persist in localStorage
  useEffect(() => {
    if (activeTab) {
      const currentRaw = (badges as any)[activeTab] || (activeTab === 'finished' ? reportData.finishedTotal : activeTab === 'stock' ? lowStockAlerts.length : 0);
      if (currentRaw > 0) {
        markTabBadgeDismissed(activeTab, currentRaw);
      }
    }
  }, [activeTab, badges, reportData.finishedTotal, lowStockAlerts.length]);

  const normalizeShortageText = (value: string = '') =>
    value
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();

  const getShortagesForItem = (item: MenuItem, selectedToppings: any[] = []) => {
    const haystack = normalizeShortageText([
      item.name || '',
      item.desc || '',
      ...(selectedToppings || []).map((t: any) => t?.name || '')
    ].join(' '));

    return menuShortages.filter(rule => {
      if (!rule.active || !rule.keyword?.trim()) return false;
      const keyword = normalizeShortageText(rule.keyword);
      return keyword && haystack.includes(keyword);
    });
  };

  const persistMenuShortages = async (next: MenuShortage[]) => {
    if (!db) return;
    await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'config', 'menu_shortages'), { data: next });
    setMenuShortages(next);
  };

  const handleAddMenuShortage = async () => {
    const keyword = shortageForm.keyword.trim();
    if (!keyword) {
      showMessage("Escribí el ingrediente o producto faltante", "error");
      return;
    }

    const normalized = normalizeShortageText(keyword);
    const withoutSame = menuShortages.filter(r => normalizeShortageText(r.keyword) !== normalized);
    const next: MenuShortage[] = [
      ...withoutSame,
      {
        id: `shortage-${Date.now()}`,
        keyword,
        mode: shortageForm.mode,
        active: true,
        note: shortageForm.note.trim(),
        createdAt: Date.now()
      }
    ];

    try {
      await persistMenuShortages(next);
      setShortageForm({ keyword: '', mode: 'warn', note: '' });
      showMessage(`Faltante "${keyword}" activado`, "success");
    } catch (e: any) {
      showMessage(`No se pudo guardar el faltante: ${e.message}`, "error");
    }
  };

  const handleToggleMenuShortage = async (id: string) => {
    try {
      await persistMenuShortages(menuShortages.map(r => r.id === id ? { ...r, active: !r.active } : r));
    } catch (e: any) {
      showMessage(`No se pudo actualizar el faltante: ${e.message}`, "error");
    }
  };

  const handleDeleteMenuShortage = async (id: string) => {
    try {
      await persistMenuShortages(menuShortages.filter(r => r.id !== id));
    } catch (e: any) {
      showMessage(`No se pudo eliminar el faltante: ${e.message}`, "error");
    }
  };

  const addToCart = (item: MenuItem, selectedToppings: any[], initialQty = 1) => {
    const shortages = getShortagesForItem(item, selectedToppings);
    const blocked = shortages.filter(r => r.mode === 'block');
    const warnings = shortages.filter(r => r.mode === 'warn');

    if (blocked.length > 0) {
      const names = blocked.map(r => r.keyword).join(', ');
      showMessage(`NO DISPONIBLE: ${item.name} lleva ${names}`, "error");
      return false;
    }

    if (warnings.length > 0) {
      const detail = warnings
        .map(r => `${r.keyword}${r.note ? ` (${r.note})` : ''}`)
        .join(', ');
      const proceed = window.confirm(
        `⚠️ FALTANTE EN ESTE PRODUCTO\n\n${item.name}\nFalta: ${detail}\n\n¿Agregar igual al pedido?`
      );
      if (!proceed) return false;
    }

    const toppingsCost = calculateToppingsCost(item, selectedToppings);
    const finalPrice = item.price + (toppingsCost / initialQty);
    setCart(prev => [
      ...prev,
      {
        ...item,
        cartId: Math.random().toString(36).substr(2,9),
        selectedToppings,
        finalPrice,
        quantity: initialQty
      }
    ]);
    return true;
  };

  const updateQuantity = (cartId: string, delta: number) => { 
    setCart(prev => prev.map(it => { 
      if (it.cartId === cartId) { 
        const newQ = (it.quantity || 1) + delta; 
        return newQ > 0 ? { ...it, quantity: newQ } : null; 
      } 
      return it; 
    }).filter(Boolean) as CartItem[]); 
  };

  const cartTotal = Math.round(cart.reduce((a, b) => a + ((b.finalPrice || 0) * (b.quantity || 1)), 0));

  const handleOpenRegister = async (skipStock = false) => {
    const rawVal = String(initialCashInput).trim();
    const amount = rawVal !== '' ? (parseFloat(rawVal) || 0) : 0;
    if (isNaN(amount) || amount < 0) {
      showMessage("Ingrese un monto de efectivo inicial válido (ej: 0 o más)", "error");
      return;
    }
    
    // Convert inputs into numeric record
    const parsedStock: Record<string, number> = {}; 
    stockItems.forEach(item => { 
      if (skipStock) {
        parsedStock[item.firestoreId] = 0;
      } else {
        const val = initialStockInput[item.firestoreId];
        parsedStock[item.firestoreId] = (val !== undefined && val !== '') ? (parseFloat(val) || 0) : 0; 
      }
    });

    const newRegisterState: RegisterConfig = {
      isOpen: true,
      initialCash: amount,
      currentCash: amount,
      initialStock: parsedStock,
      currentStock: parsedStock,
      openedAt: Date.now(),
      sessionId: `SESSION-${Date.now()}`,
      isLoaded: true
    };

    // 1. Immediately update local state so the UI unlocks without delay
    setRegister(newRegisterState);
    setInitialCashInput(''); 
    setInitialStockInput({});
    setActiveTab('pos');
    showMessage(skipStock ? `✅ Caja abierta con $${amount} (Stock iniciado en 0)` : `✅ Caja abierta con $${amount} e inventario cargado`, 'success');

    // 2. Persist to localStorage & Firestore
    try {
      localStorage.setItem('nextcrm_register', JSON.stringify(newRegisterState));
    } catch (_) {}

    try {
      if (db) {
        await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'config', 'register'), newRegisterState);
      }
    } catch (e: any) {
      console.error("Error al sincronizar apertura de caja:", e);
    }
  };

  const handlePrintClosureReport = (overrideSession?: SessionData, mode: 'full' | 'thermal' = 'full') => {
    let dataToPrint: CashClosureReportData;

    if (overrideSession) {
      const ordersList = overrideSession.orders ? overrideSession.orders.map((o: any) => ({
        id: o.id,
        time: o.time || '',
        type: o.type || 'Local',
        clientName: o.clientName || o.client?.name || 'Consumidor Final',
        paymentMethod: o.paymentMethod || 'Efectivo',
        total: o.total,
        tip: o.tip || 0
      })) : [];

      const orderTypesBreakdown: Record<string, { count: number; total: number }> = {};
      ordersList.forEach(o => {
        const type = o.type || 'Local';
        if (!orderTypesBreakdown[type]) orderTypesBreakdown[type] = { count: 0, total: 0 };
        orderTypesBreakdown[type].count += 1;
        orderTypesBreakdown[type].total += o.total;
      });

      dataToPrint = {
        sessionId: overrideSession.sessionId,
        openedAt: overrideSession.openedAt,
        closedAt: overrideSession.closedAt,
        initialCash: overrideSession.initialCash,
        finalCash: overrideSession.finalCash,
        totalSales: overrideSession.totalSales,
        totalTips: overrideSession.totalTips,
        orderCount: overrideSession.orderCount,
        methods: overrideSession.methodsBreakdown || {},
        physicalTotals: overrideSession.physicalTotals || reportData.physicalTotals,
        itemsSold: overrideSession.itemsSoldBreakdown || {},
        ordersList,
        orderTypesBreakdown
      };
    } else {
      const finishedOrders = orders.filter(o => o.status === 'Finalizado' && !o.isArchived);
      const ordersList = finishedOrders.map(o => ({
        id: o.id,
        time: o.time || '',
        type: o.type || 'Local',
        clientName: o.client?.name || 'Consumidor Final',
        paymentMethod: o.paymentMethod || 'Efectivo',
        total: o.total,
        tip: o.tip || 0
      }));

      const orderTypesBreakdown: Record<string, { count: number; total: number }> = {};
      finishedOrders.forEach(o => {
        const type = o.type || 'Local';
        if (!orderTypesBreakdown[type]) orderTypesBreakdown[type] = { count: 0, total: 0 };
        orderTypesBreakdown[type].count += 1;
        orderTypesBreakdown[type].total += o.total;
      });

      dataToPrint = {
        sessionId: register.sessionId || `SESSION-${Date.now()}`,
        openedAt: register.openedAt,
        closedAt: Date.now(),
        initialCash: register.initialCash || 0,
        finalCash: register.currentCash || 0,
        totalSales: reportData.totalSales,
        totalTips: reportData.totalTips,
        orderCount: reportData.finishedTotal,
        methods: reportData.methods,
        physicalTotals: reportData.physicalTotals,
        itemsSold: reportData.itemsSold,
        ordersList,
        orderTypesBreakdown
      };
    }

    if (mode === 'thermal') {
      printCashClosureTicket(dataToPrint);
    } else {
      printFullAccountingReport(dataToPrint);
    }
  };

  const handleCloseRegister = async (force = false) => {
    if (!register.isOpen) return;
    const pendingOrders = orders.filter(o => !o.isArchived && o.status !== 'Finalizado');
    if (pendingOrders.length > 0 && !force) { 
      setResolvePendingModal({ isOpen: true, pending: pendingOrders }); 
      return; 
    }
    try {
        const finishedOrders = orders.filter(o => o.status === 'Finalizado' && !o.isArchived);
        const sessionData: SessionData = { 
          sessionId: register.sessionId || null, 
          openedAt: register.openedAt || Date.now(), 
          closedAt: Date.now(), 
          initialCash: register.initialCash || 0, 
          finalCash: register.currentCash || 0, 
          totalSales: reportData.totalSales, 
          totalTips: reportData.totalTips, 
          methodsBreakdown: reportData.methods, 
          itemsSoldBreakdown: reportData.itemsSold, 
          physicalTotals: reportData.physicalTotals,
          orderCount: finishedOrders.length, 
          orders: finishedOrders.map(o => ({ 
            id: o.id, 
            total: o.total, 
            time: o.time || '',
            type: o.type || 'Local',
            clientName: o.client?.name || 'Consumidor Final',
            paymentMethod: o.paymentMethod || 'Efectivo',
            tip: o.tip || 0,
            items: o.items 
          })) 
        };

        handlePrintClosureReport(undefined, 'full');

        await addDoc(collection(db, 'artifacts', appId, 'public', 'data', 'sessions'), sessionData);
        const activeOrders = orders.filter(o => !o.isArchived);
        for (const order of activeOrders) { 
          await updateDoc(doc(db, 'artifacts', appId, 'public', 'data', 'orders', order.firestoreId), { isArchived: true }); 
        }
        await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'config', 'register'), { isOpen: false, initialCash: 0, currentCash: 0, sessionId: null });
        setResolvePendingModal({ isOpen: false, pending: [] }); 
        showMessage("Caja cerrada correctamente e informe de contabilidad impreso");
    } catch (e: any) { showMessage("Error al cerrar caja: " + e.message, "error"); }
  };

  const clearForm = () => { 
    setCart([]); 
    setClientInfo({name:'', phone:'', address:'', zone:''}); 
    setCashProvided('');
    setPaymentMethod('A confirmar');
    setOrderTip('0');
    setIsScheduled(false); 
    setScheduledTime(''); 
    setEditingOrder(null); 
    setOrderNotes(''); 
    setPosStep(1);
    setActiveCategory('TODOS');
    setActiveTab('pos');
  };

  const handleEditOrder = (order: OrderData) => {
    const isMesa = order.type === 'Mesa';
    let displayName = order.client?.name || '';
    if (isMesa && displayName.startsWith('MESA ')) displayName = displayName.replace('MESA ', '');
    const itemsWithIds = order.items.map(it => ({ ...it, cartId: Math.random().toString(36).substr(2,9) }));
    setCart(itemsWithIds as any); 
    setClientInfo({ name: displayName, phone: order.client?.phone || '', address: order.client?.address || '', zone: order.client?.zone || '' }); 
    setOrderType(order.type); 
    setPaymentMethod(order.paymentMethod); 
    setCashProvided((order as any).paymentAmount ? String((order as any).paymentAmount) : (order.cashProvided ? order.cashProvided.toString() : '')); 
    setIsScheduled(order.isScheduled || false);
    if (order.isScheduled && order.scheduledTime) { 
      const d = new Date(order.scheduledTime); 
      setScheduledTime(`${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`); 
    } else { 
      setScheduledTime(''); 
    }
    setOrderNotes(order.notes || ''); 
    setEditingOrder(order); 
    setPosStep(1);
    setActiveTab('pos'); 
    showMessage("Comanda cargada para editar");
  };

  const handleCheckout = async (returnToKitchen = false): Promise<boolean> => {
    if (!db) {
      showMessage("No se pudo inicializar la base de datos.", "error");
      return false;
    }

    // No bloquear el cobro por el estado local de Firebase Auth.
    // Intentamos guardar directamente; Firestore devolverá el error real si hay un problema de permisos/conexión.
    // Si existe una sesión Firebase, la usamos automáticamente.
    const firebaseUser = user || auth?.currentUser || null;

    // El pedido puede cobrarse y enviarse a cocina aunque la caja física esté cerrada.
    // Si la caja está abierta, el efectivo también se suma al arqueo físico.
    if (cart.length === 0) {
      showMessage("El carrito está vacío", "error");
      return false;
    }
    if (isScheduled && !scheduledTime) {
      showMessage("Indique hora de entrega", "error");
      return false;
    }
    const normalizedOrderType = String(orderType || 'Local').trim().toLowerCase();
    const canDeferPayment = ['local', 'mostrador', 'retiro', 'mesa', 'salon', 'salón', 'mesas'].includes(normalizedOrderType);
    const deferPayment = canDeferPayment && paymentMethod === 'A confirmar';

    if (!canDeferPayment && paymentMethod === 'A confirmar') {
      showMessage("Elegí una forma de pago para cobrar", "error");
      return false;
    }

    const checkoutTip = deferPayment ? 0 : (parseFloat(orderTip) || 0);
    const checkoutTotal = cartTotal + checkoutTip;
    const checkoutProcessor = getPaymentProcessorNet(deferPayment ? 'A confirmar' : paymentMethod, checkoutTotal);
    const checkoutCashReceived = !deferPayment && paymentMethod === 'Efectivo'
      ? (parseFloat(cashProvided) || checkoutTotal)
      : 0;
    const checkoutPaymentAmount = !deferPayment && ['Efectivo', 'Débito'].includes(paymentMethod)
      ? (parseFloat(cashProvided) || checkoutTotal)
      : (!deferPayment ? checkoutTotal : 0);

    if (!deferPayment && paymentMethod === 'Efectivo' && checkoutCashReceived < checkoutTotal) {
      showMessage(`Faltan ${checkoutTotal - checkoutCashReceived} para completar el cobro`, "error");
      return false;
    }

    setIsSubmitting(true);
    try {
        const isMesa = orderType === 'Mesa';
        if (!isMesa && ((clientInfo.name && clientInfo.name.trim() !== '') || (clientInfo.phone && clientInfo.phone.trim() !== ''))) {
            const existingClient = clients.find(c => { 
              const infoP = String(clientInfo.phone || '').replace(/\D/g, '');
              const infoN = String(clientInfo.name || '').trim().toLowerCase();
              const cP = String(c.phone || '').replace(/\D/g, '');
              const cN = String(c.name || '').trim().toLowerCase();
              return (infoP !== '' && cP === infoP) ||
                (infoN !== '' && infoN !== 'sin nombre' && infoN !== 'consumidor final' && cN === infoN);
            });
            if (existingClient) {
                const updates: any = {}; 
                if (clientInfo.name && existingClient.name !== clientInfo.name) updates.name = clientInfo.name; 
                if (clientInfo.phone && existingClient.phone !== clientInfo.phone) updates.phone = clientInfo.phone; 
                if (clientInfo.address && existingClient.address !== clientInfo.address) updates.address = clientInfo.address; 
                if (clientInfo.zone && existingClient.zone !== clientInfo.zone) updates.zone = clientInfo.zone;
                if (Object.keys(updates).length > 0) await updateDoc(doc(db, 'artifacts', appId, 'public', 'data', 'clients', existingClient.firestoreId), updates);
            } else { 
              await addDoc(collection(db, 'artifacts', appId, 'public', 'data', 'clients'), { 
                name: clientInfo.name || 'Sin Nombre', phone: clientInfo.phone || '', address: clientInfo.address || '', zone: clientInfo.zone || '', createdAt: Date.now() 
              }); 
            }
        }
        let scheduledTimestamp = null;
        if (isScheduled && scheduledTime) {
          const [hours, minutes] = scheduledTime.split(':');
          const d = new Date();
          d.setHours(parseInt(hours), parseInt(minutes), 0, 0);
          if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
          scheduledTimestamp = d.getTime();
        }
        const tableNum = isMesa ? (clientInfo.tableNumber || 1) : null;
        const waiterName = isMesa 
          ? (clientInfo.assignedWaiter || (currentUser.role === 'mozo' ? currentUser.displayName : 'Moza 1'))
          : null;

        const orderData: any = {
          id: editingOrder ? editingOrder.id : `#${String(orders.length + 1).padStart(4, '0')}`, 
          type: orderType || 'Local', 
          reference: orderType === 'Envío' ? 'ENVÍO' : (orderType === 'Web' ? 'PEDIDO WEB' : (orderType === 'Mesa' ? `MESA #${tableNum}` : 'LOCAL')), 
          client: { 
            name: isMesa 
              ? (clientInfo.name ? `${clientInfo.name} (Mesa #${tableNum})` : `Mesa #${tableNum}`) 
              : (clientInfo.name || 'Sin Nombre'), 
            phone: isMesa ? 'N/A' : (clientInfo.phone || 'N/A'), 
            address: isMesa ? 'N/A' : (clientInfo.address || 'N/A'), 
            zone: isMesa ? 'N/A' : (clientInfo.zone || 'N/A'),
            tableNumber: tableNum,
            assignedWaiter: waiterName
          }, 
          tableNumber: tableNum,
          assignedWaiter: waiterName,
          items: cart.map(it => ({ 
            id: it.id || 'N/A', name: it.name || 'Item', price: it.price || 0, finalPrice: it.finalPrice || 0, quantity: it.quantity || 1, selectedToppings: it.selectedToppings || [], isPortion: it.isPortion || false 
          })), 
          total: cartTotal,
          tip: checkoutTip,
          paymentMethod: deferPayment ? 'A confirmar' : (paymentMethod || 'Efectivo'),
          processorFeeProvider: checkoutProcessor.provider,
          processorFeeRate: checkoutProcessor.rate,
          processorFeeAmount: checkoutProcessor.feeAmount,
          processorNetAmount: checkoutProcessor.netAmount,
          cashProvided: !deferPayment && paymentMethod === 'Efectivo' ? checkoutCashReceived : 0,
          cashReceived: !deferPayment && paymentMethod === 'Efectivo' ? checkoutCashReceived : 0,
          paymentAmount: checkoutPaymentAmount,
          changeDue: !deferPayment && paymentMethod === 'Efectivo' ? Math.max(0, checkoutCashReceived - checkoutTotal) : 0,
          status: editingOrder ? (returnToKitchen ? 'Preparando' : editingOrder.status) : 'Preparando',
          createdAt: editingOrder ? editingOrder.createdAt : Date.now(),
          time: editingOrder ? editingOrder.time : new Date().toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'}),
          isScheduled: isScheduled,
          scheduledTime: scheduledTimestamp,
          isPaid: deferPayment ? false : true,
          paidAt: deferPayment ? null : (editingOrder?.paidAt || Date.now()),
          isArchived: editingOrder ? editingOrder.isArchived : false, 
          notes: orderNotes, 
          assignedDriver: editingOrder ? editingOrder.assignedDriver : null, 
          assignedDriverId: editingOrder ? editingOrder.assignedDriverId : null,
          sessionId: register.sessionId || null 
        };
        if (editingOrder) {
          await updateDoc(doc(db, 'artifacts', appId, 'public', 'data', 'orders', editingOrder.firestoreId), orderData);
          setOrders(prev => prev.map(o =>
            o.firestoreId === editingOrder.firestoreId
              ? ({ ...o, ...orderData, firestoreId: editingOrder.firestoreId } as OrderData)
              : o
          ));
          await writeOrderAudit('PEDIDO_EDITADO', editingOrder, {
            type: orderData.type,
            ticketCode: getTicketCode({ id: editingOrder.id, type: orderData.type }),
            total: orderData.total,
            status: orderData.status,
            notes: orderData.notes || ''
          }, currentUser.role === 'cajero' || currentUser.role === 'mozo');
        } else {
          const createdRef = await addDoc(collection(db, 'artifacts', appId, 'public', 'data', 'orders'), orderData);
          const localOrder = { ...orderData, firestoreId: createdRef.id } as OrderData;
          setOrders(prev => [localOrder, ...prev.filter(o => o.firestoreId !== createdRef.id)]);

          if (isMesa) {
            printOrderTicket(localOrder, { auto: true });
            await writeOrderAudit('TICKET_IMPRESO_AUTOMATICO', localOrder, {
              type: localOrder.type,
              ticketCode: getTicketCode(localOrder),
              automatic: true,
              sessionId: register.sessionId || null
            }, false);
          }
        }

        // Si la caja está abierta, reflejar inmediatamente el cobro en efectivo.
        // Tarjetas y transferencias se calculan desde los pedidos pagados.
        const wasAlreadyPaid = !!editingOrder?.isPaid;
        if (!deferPayment && !wasAlreadyPaid && register.isOpen && paymentMethod === 'Efectivo') {
          const newCash = (register.currentCash || 0) + checkoutTotal;
          await updateDoc(doc(db, 'artifacts', appId, 'public', 'data', 'config', 'register'), {
            currentCash: newCash
          });
          setRegister(prev => ({ ...prev, currentCash: newCash }));
        }

        showMessage(
          deferPayment
            ? `Pedido enviado a KDS • cuenta abierta para ${normalizedOrderType === 'mesa' ? 'cerrar la mesa' : 'cobrar al entregar'}`
            : `Pedido cobrado (${paymentMethod}) y enviado a KDS${checkoutProcessor.rate > 0 ? ` • Comisión ${checkoutProcessor.ratePercent.toLocaleString('es-UY')}%: -${checkoutProcessor.feeAmount.toFixed(2)} • Neto: ${checkoutProcessor.netAmount.toFixed(2)}` : ''}`,
          "success"
        );
        clearForm();
        if (returnToKitchen) setActiveTab('kitchen');
        return true;
    } catch (e: any) {
        console.error("Error cobrando/enviando pedido:", e);
        const code = String(e?.code || '');
        const message = String(e?.message || '');
        if (code.includes('permission-denied') || message.toLowerCase().includes('permission')) {
          showMessage("Firebase rechazó el guardado por permisos. Hay que habilitar el acceso de esta copia en Firebase.", "error");
        } else if (code.includes('unavailable') || message.toLowerCase().includes('network')) {
          showMessage("No se pudo comunicar con Firebase. Revisá internet y reintentá.", "error");
        } else {
          showMessage("Error al cobrar: " + (message || code || "No se pudo guardar el pedido"), "error");
        }
        return false;
    } finally {
        setIsSubmitting(false);
    }
  };

  const finalizeOrder = async (order: OrderData, cash: string, tipAmount: string, chosenPaymentMethod?: string) => {
    if (!order.isPaid && register.isLoaded && !register.isOpen) { showMessage("Abra la caja primero", "error"); return; }
    
    const paymentMethodToUse = chosenPaymentMethod || editOrderModal.selectedPaymentMethod || order.paymentMethod || 'Efectivo';

    if (paymentMethodToUse === 'A confirmar') return showMessage("Debes seleccionar un método de pago real para cobrar", "error");
    if (order.type === 'Envío' && ['Débito', 'Crédito'].includes(paymentMethodToUse) && !editOrderModal.voucherDelivered) return showMessage("Confirme entrega del voucher", "error");
    if (paymentMethodToUse === 'Transferencia' && !editOrderModal.transferConfirmed) return showMessage("Confirme recepción de transferencia", "error");

    const tip = parseFloat(tipAmount) || 0; 
    const finalTotal = (order.total || 0) + tip;
    const processor = getPaymentProcessorNet(paymentMethodToUse, finalTotal);
    
    const newCurrentStock = { ...(register.currentStock || {}) };

    const getGeneralFainaStock = () => {
      // El stock físico se carga una sola vez como "Fainá".
      // Fainá Común y Fainá de la Casa JPS/JPM consumen de este mismo total.
      const exactGeneral = stockItems.find(s => {
        const name = (s.name || '').trim().toLowerCase();
        return name === 'fainá' || name === 'faina' || name === 'fainá total' || name === 'faina total';
      });
      if (exactGeneral) return exactGeneral;

      return stockItems.find(s => {
        const name = (s.name || '').toLowerCase();
        const category = (s.category || '').toLowerCase();
        const isFaina = name.includes('fainá') || name.includes('faina') || category.includes('fainá') || category.includes('faina');
        const isVariant = name.includes('común') || name.includes('comun') || name.includes('casa') || name.includes('muzzarella') || name.includes('ddl');
        return isFaina && !isVariant;
      });
    };

    order.items.forEach(it => {
        const itemName = it.name.toLowerCase();
        const qty = it.quantity || 1;
        
        if (itemName.includes('1 metro muzzarella + 2 fainás') || (itemName.includes('metro') && itemName.includes('fainá'))) {
            let pizzaStock = stockItems.find(s => s.name.toLowerCase().includes('pizza') && !s.name.toLowerCase().includes('pizzeta'));
            const fainaStock = getGeneralFainaStock();
            if (pizzaStock) newCurrentStock[pizzaStock.firestoreId] = Math.round(((newCurrentStock[pizzaStock.firestoreId] || 0) - (1 * qty)) * 100) / 100;
            if (fainaStock) newCurrentStock[fainaStock.firestoreId] = Math.max(0, Math.round(((newCurrentStock[fainaStock.firestoreId] || 0) - (2 * qty)) * 100) / 100);
        } else if (
            itemName.includes('fain') &&
            (
              itemName.includes('común') ||
              itemName.includes('comun') ||
              (
                itemName.includes('casa') &&
                (itemName.includes('jps') || itemName.includes('jpm'))
              )
            )
        ) {
            const fainaStock = getGeneralFainaStock();
            if (fainaStock) {
              newCurrentStock[fainaStock.firestoreId] = Math.max(
                0,
                Math.round(((newCurrentStock[fainaStock.firestoreId] || 0) - qty) * 100) / 100
              );
            }
        } else if (itemName.includes('figaza')) {
            let figazaStock = stockItems.find(s => s.name.toLowerCase().includes('figaza'));
            if (figazaStock) {
                let metersToDeduct = 1;
                if (itemName.includes('1/2 metro') || itemName.includes('medio metro')) metersToDeduct = 0.5;
                newCurrentStock[figazaStock.firestoreId] = Math.round(((newCurrentStock[figazaStock.firestoreId] || 0) - (metersToDeduct * qty)) * 100) / 100;
            }
        } else if (itemName.includes('pizza') && !itemName.includes('pizzeta')) {
            let pizzaStock = stockItems.find(s => s.name.toLowerCase() === 'pizza' || (s.name.toLowerCase().includes('pizza') && !s.name.toLowerCase().includes('pizzeta')));
            if (pizzaStock) {
                let metersToDeduct = 1;
                if (itemName.includes('1/2 metro') || itemName.includes('medio metro')) metersToDeduct = 0.5;
                else if (itemName.includes('porción') || itemName.includes('porcion')) metersToDeduct = 0.25;
                newCurrentStock[pizzaStock.firestoreId] = Math.round(((newCurrentStock[pizzaStock.firestoreId] || 0) - (metersToDeduct * qty)) * 100) / 100;
            }
        } else {
            let stockItem = stockItems.find(s => s.name.toLowerCase() === itemName);
            if (!stockItem) {
                stockItem = stockItems.find(s => {
                    const sName = s.name.toLowerCase();
                    if ((sName === 'fainá' || sName === 'faina') && itemName.includes('fain')) return true;
                    if (sName === 'pizzeta' && itemName.includes('pizzeta')) return true;
                    if (sName.includes('sándwich') && itemName.includes('sándwich')) return true;
                    if (sName.includes('flan') && itemName.includes('flan')) return true;
                    if (sName.includes('chajá') && itemName.includes('chajá')) return true;
                    if (sName.includes('refresco') && (itemName.includes('refresco') || itemName.includes('coca') || itemName.includes('fanta'))) return true;
                    if (sName.includes('cerveza') && itemName.includes('cerveza')) return true;
                    if (sName.includes('agua') && itemName.includes('agua')) return true;
                    return false;
                });
            }
            if (stockItem) {
                newCurrentStock[stockItem.firestoreId] = Math.round(((newCurrentStock[stockItem.firestoreId] || 0) - qty) * 100) / 100;
            }
        }
    });

    try {
        let createdCfe: CfeDocument | null = null;
        if (dgiConfig.enabled && dgiConfig.autoEmitOnCheckout) {
          const clientDocType = order.client?.phone?.length === 12 ? 'RUT' : 'SIN_DOCUMENTO';
          const { cfeDoc, updatedConfig } = createCfeDocumentFromOrder(
            { ...order, total: finalTotal },
            dgiConfig,
            clientDocType,
            '',
            dgiConfig.defaultCfeType
          );
          createdCfe = cfeDoc;
          // save CFE doc in Firestore
          await addDoc(collection(db, 'artifacts', appId, 'public', 'data', 'cfe_documents'), cfeDoc);
          // update DGI CAE current counter in Firestore
          await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'config', 'dgi'), updatedConfig);
        }

        await updateDoc(doc(db, 'artifacts', appId, 'public', 'data', 'orders', order.firestoreId), { 
          status: 'Finalizado', 
          isPaid: true, 
          cashReceived: parseFloat(cash) || 0, 
          tip: tip, 
          paymentMethod: paymentMethodToUse,
          processorFeeProvider: processor.provider,
          processorFeeRate: processor.rate,
          processorFeeAmount: processor.feeAmount,
          processorNetAmount: processor.netAmount,
          cfeDoc: createdCfe || undefined,
        });
        const registerUpdates: any = { currentStock: newCurrentStock };
        if (!order.isPaid && paymentMethodToUse === 'Efectivo') registerUpdates.currentCash = (register.currentCash || 0) + finalTotal;
        await updateDoc(doc(db, 'artifacts', appId, 'public', 'data', 'config', 'register'), registerUpdates);
        setEditOrderModal({ isOpen: false, order: null, cashReceived: '', tip: '0', voucherDelivered: true, transferConfirmed: true, selectedPaymentMethod: 'Efectivo' }); 
        showMessage(`Venta cobrada (${paymentMethodToUse})${processor.rate > 0 ? ` • Comisión ${processor.ratePercent}%: -${processor.feeAmount.toFixed(2)} • Neto: ${processor.netAmount.toFixed(2)}` : ''}${createdCfe ? ' • e-Ticket DGI Emitido' : ''}`);
    } catch (e: any) { showMessage("Error: " + e.message, "error"); }
  };

  // DGI Management Handlers
  const handleUpdateDgiConfig = async (newConfig: DgiConfig) => {
    try {
      await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'config', 'dgi'), newConfig);
      setDgiConfig(newConfig);
      showMessage("Configuración de DGI guardada exitosamente");
    } catch (e: any) {
      showMessage("Error al guardar configuración DGI: " + e.message, "error");
    }
  };

  const handleEmitCfe = async (
    orderId: string, 
    docType: '101' | '111', 
    clientDocType: any, 
    clientDocNumber: string, 
    clientName: string
  ) => {
    const targetOrder = orders.find(o => o.id === orderId);
    if (!targetOrder) {
      showMessage("Comanda no encontrada para emitir CFE", "error");
      return;
    }

    try {
      const { cfeDoc, updatedConfig } = createCfeDocumentFromOrder(
        { ...targetOrder, client: { ...targetOrder.client, name: clientName } },
        dgiConfig,
        clientDocType,
        clientDocNumber,
        docType
      );

      // Save CFE to Firestore
      await addDoc(collection(db, 'artifacts', appId, 'public', 'data', 'cfe_documents'), cfeDoc);
      // Update DGI config CAE
      await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'config', 'dgi'), updatedConfig);
      // Update order if present
      if (targetOrder.firestoreId) {
        await updateDoc(doc(db, 'artifacts', appId, 'public', 'data', 'orders', targetOrder.firestoreId), { cfeDoc });
      }
      showMessage(`CFE ${cfeDoc.cfeTypeName} emitido con éxito a DGI`);
    } catch (e: any) {
      showMessage("Error al emitir CFE: " + e.message, "error");
    }
  };

  const handleCancelCfe = async (cfeFirestoreId: string) => {
    try {
      await updateDoc(doc(db, 'artifacts', appId, 'public', 'data', 'cfe_documents', cfeFirestoreId), {
        status: 'Anulado / Nota de Crédito'
      });
      showMessage("CFE Anulado / Nota de Crédito generada en DGI");
    } catch (e: any) {
      showMessage("Error al anular CFE: " + e.message, "error");
    }
  };

  // Support Tickets Handlers
  const handleCreateTicket = async (ticketData: Omit<SupportTicket, 'firestoreId' | 'id' | 'createdAt' | 'status'>) => {
    try {
      const ticketId = `TCK-${Date.now().toString().slice(-5)}`;
      await addDoc(collection(db, 'artifacts', appId, 'public', 'data', 'support_tickets'), {
        ...ticketData,
        id: ticketId,
        createdAt: Date.now(),
        status: 'Abierto'
      });
      showMessage("Ticket de soporte registrado correctamente");
    } catch (e: any) {
      showMessage("Error al registrar ticket: " + e.message, "error");
    }
  };

  const handleUpdateTicketStatus = async (ticketId: string, newStatus: 'Abierto' | 'En Proceso' | 'Resuelto', solutionNotes?: string) => {
    try {
      const t = supportTickets.find(x => x.firestoreId === ticketId || x.id === ticketId);
      if (t && t.firestoreId) {
        const updateData: any = { status: newStatus };
        if (solutionNotes) updateData.solutionNotes = solutionNotes;
        if (newStatus === 'Resuelto') updateData.resolvedAt = Date.now();
        await updateDoc(doc(db, 'artifacts', appId, 'public', 'data', 'support_tickets', t.firestoreId), updateData);
        showMessage(`Ticket actualizado a: ${newStatus}`);
      }
    } catch (e: any) {
      showMessage("Error al actualizar ticket: " + e.message, "error");
    }
  };

  const handleDirectDispatch = async (order: OrderData) => { 
    try { 
      await updateDoc(doc(db, 'artifacts', appId, 'public', 'data', 'orders', order.firestoreId), { status: 'Pendiente' }); 
      const safeType = String(order.type || '').trim().toLowerCase(); 
      if (['envío', 'envio', 'delivery'].includes(safeType)) { 
        setDeliveryShareModal({ isOpen: true, order }); 
      } else if (['web', 'pedido web'].includes(safeType)) { 
        showMessage("Despachado a Pedidos Web"); 
      } else { 
        showMessage(`Despachado a ${safeType === 'mesa' ? 'Mesas' : 'Mostrador'}`); 
      } 
    } catch (e: any) { showMessage("Error: " + e.message, "error"); } 
  };

  const notifyClientWhatsApp = (order: OrderData) => { 
    if (!order.client?.phone || order.client.phone === 'N/A') return showMessage("El cliente no tiene teléfono", "error"); 
    let phone = String(order.client.phone).replace(/[^0-9]/g, ''); 
    if (phone.startsWith('09') && phone.length === 9) phone = '598' + phone.substring(1); 
    let msg = order.type === 'Envío' 
      ? `¡Hola ${order.client.name}! Tu pedido ${order.id} ya va en camino 🛵. Total: $${order.total}.` 
      : `¡Hola ${order.client.name}! Tu pedido ${order.id} ya está listo para retirar 🍕. Total: $${order.total}.`; 
    window.open(`https://wa.me/${phone}?text=${encodeURIComponent(msg)}`, '_blank'); 
  };

  // Stock CRUD Operations
  const handleUpdateStockQty = async (itemId: string, newQty: number) => {
    if (!register.isOpen) return showMessage("Caja cerrada", "error");
    try {
      const updatedStock = { ...(register.currentStock || {}), [itemId]: Math.max(0, newQty) };
      await updateDoc(doc(db, 'artifacts', appId, 'public', 'data', 'config', 'register'), { currentStock: updatedStock });
      showMessage("Stock actualizado");
    } catch (e: any) { showMessage("Error actualizando stock: " + e.message, "error"); }
  };

  const handleCreateStockItem = async () => {
    if (!newStockItemForm.name.trim()) return showMessage("Ingrese nombre del artículo", "error");
    try {
      const normalizedStockName = newStockItemForm.name.trim().toLowerCase();
      const normalizedStockCategory = newStockItemForm.category.toLowerCase();
      const isFainaStock =
        normalizedStockName.includes('fainá') ||
        normalizedStockName.includes('faina') ||
        normalizedStockCategory.includes('fainá') ||
        normalizedStockCategory.includes('faina');

      await addDoc(collection(db, 'artifacts', appId, 'public', 'data', 'stockItems'), {
        name: newStockItemForm.name.trim(),
        category: newStockItemForm.category,
        unit: isFainaStock ? 'Porciones' : (newStockItemForm.unit || 'Unidades')
      });
      setNewStockItemForm({ name: '', category: 'Pizzas', unit: 'Metros' });
      setNewStockItemModal(false);
      showMessage("Artículo de stock agregado");
    } catch (e: any) { showMessage("Error al guardar stock: " + e.message, "error"); }
  };

  const handleDeleteStockItem = async (itemId: string) => {
    if (!window.confirm("¿Está seguro de eliminar este artículo del inventario de stock?")) return;
    try {
      await deleteDoc(doc(db, 'artifacts', appId, 'public', 'data', 'stockItems', itemId));
      showMessage("Artículo eliminado del stock");
    } catch (e: any) { showMessage("Error al eliminar: " + e.message, "error"); }
  };

  // Client CRUD Operations
  const handleCreateClient = async () => {
    if (!newClientForm.name.trim()) return showMessage("Ingrese nombre del cliente", "error");

    const cleanPhone = String(newClientForm.phone || '').replace(/\D/g, '');
    const cleanName = String(newClientForm.name || '').trim().toLowerCase();

    try {
      const existing = clients.find(client => {
        const existingPhone = String(client.phone || '').replace(/\D/g, '');
        const existingName = String(client.name || '').trim().toLowerCase();
        return (cleanPhone && existingPhone === cleanPhone) ||
          (cleanName && cleanName !== 'sin nombre' && existingName === cleanName);
      });

      if (existing?.firestoreId) {
        await updateDoc(doc(db, 'artifacts', appId, 'public', 'data', 'clients', existing.firestoreId), {
          name: newClientForm.name.trim() || existing.name || 'Cliente',
          phone: newClientForm.phone.trim() || existing.phone || '',
          address: newClientForm.address.trim() || existing.address || '',
          zone: newClientForm.zone.trim() || existing.zone || '',
          updatedAt: Date.now()
        });
        setNewClientForm({ name: '', phone: '', address: '', zone: '' });
        setNewClientModal(false);
        showMessage("Ese cliente ya existía: se actualizó la misma ficha sin duplicarlo.");
        return;
      }

      await addDoc(collection(db, 'artifacts', appId, 'public', 'data', 'clients'), {
        name: newClientForm.name.trim(),
        phone: newClientForm.phone.trim(),
        address: newClientForm.address.trim(),
        zone: newClientForm.zone.trim(),
        createdAt: Date.now()
      });
      setNewClientForm({ name: '', phone: '', address: '', zone: '' });
      setNewClientModal(false);
      showMessage("Cliente registrado exitosamente");
    } catch (e: any) { showMessage("Error al registrar cliente: " + e.message, "error"); }
  };

  const handleUpdateClient = async () => {
    if (!editingClient || !editingClient.name.trim()) return;
    try {
      await updateDoc(doc(db, 'artifacts', appId, 'public', 'data', 'clients', editingClient.firestoreId), {
        name: editingClient.name,
        phone: editingClient.phone || '',
        address: editingClient.address || '',
        zone: editingClient.zone || ''
      });
      setEditingClient(null);
      showMessage("Cliente actualizado");
    } catch (e: any) { showMessage("Error al actualizar cliente: " + e.message, "error"); }
  };

  const handleDeleteClient = async (firestoreId: string) => {
    if (!window.confirm("¿Está seguro de eliminar este cliente del directorio?")) return;
    try {
      await deleteDoc(doc(db, 'artifacts', appId, 'public', 'data', 'clients', firestoreId));
      showMessage("Cliente eliminado");
    } catch (e: any) { showMessage("Error al eliminar cliente: " + e.message, "error"); }
  };

  const handleRestoreClientsFromHistory = async () => {
    if (!db) return;
    try {
      const virtuals = allClients.filter(c => c.isVirtual);
      if (virtuals.length === 0) {
        return showMessage("Todos los clientes del historial ya están guardados en la base de datos permanente.");
      }
      let count = 0;
      for (const c of virtuals) {
        await addDoc(collection(db, 'artifacts', appId, 'public', 'data', 'clients'), {
          name: c.name || 'Sin Nombre',
          phone: c.phone || '',
          address: c.address || '',
          zone: c.zone || '',
          createdAt: Date.now()
        });
        count++;
      }
      showMessage(`¡Se restauraron ${count} clientes recuperados desde el historial!`);
    } catch (e: any) {
      showMessage("Error al restaurar clientes: " + e.message, "error");
    }
  };

  // Product / Menu CRUD Operations
  const handleCleanDuplicates = async () => {
    const cleanedMenu: Record<string, MenuItem[]> = {};
    let duplicatesRemoved = 0;
    
    Object.keys(menu).forEach(cat => {
      const canonicalCat = canonicalMenuCategory(cat);
      if (!cleanedMenu[canonicalCat]) cleanedMenu[canonicalCat] = [];

      const seen = new Set(
        cleanedMenu[canonicalCat].map(it => (it.name || '').trim().toLowerCase())
      );

      (menu[cat] || []).forEach(it => {
        const norm = (it.name || '').trim().toLowerCase();
        if (!norm || seen.has(norm)) {
          duplicatesRemoved++;
          return;
        }
        seen.add(norm);
        cleanedMenu[canonicalCat].push(it);
      });
    });

    try {
      await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'config', 'menu'), { data: cleanedMenu });
      setMenu(cleanedMenu);
      if (duplicatesRemoved > 0) {
        showMessage(`¡Se eliminaron ${duplicatesRemoved} productos duplicados del menú exitosamente!`);
      } else {
        showMessage("No se encontraron productos duplicados en el menú.");
      }
    } catch (e: any) {
      showMessage("Error al limpiar duplicados: " + e.message, "error");
    }
  };

  const handleCreateProduct = async () => {
    const trimmedName = newProductForm.name.trim();
    if (!trimmedName) return showMessage("Ingrese el nombre del producto", "error");
    const priceNum = parseFloat(newProductForm.price);
    if (isNaN(priceNum) || priceNum < 0) return showMessage("Ingrese un precio válido (número positivo)", "error");
    
    const catKey = canonicalMenuCategory(newProductForm.category || 'pizzas');
    
    // Check if name already exists in the same category
    const existsInCat = (menu[catKey] || []).some(
      (it: MenuItem) => it.name.trim().toLowerCase() === trimmedName.toLowerCase()
    );
    if (existsInCat) {
      return showMessage(`Ya existe un producto llamado "${trimmedName}" en la categoría ${catKey}.`, "error");
    }

    const newItem: MenuItem = {
      id: `prod-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      name: trimmedName,
      desc: newProductForm.desc.trim(),
      price: priceNum,
      isPortion: !!newProductForm.isPortion,
      isMeter: !!newProductForm.isMeter,
      hasToppings: !!newProductForm.hasToppings,
      maxToppings: newProductForm.maxToppings || 4
    };

    const updatedMenu = { ...menu };
    if (!updatedMenu[catKey]) updatedMenu[catKey] = [];
    updatedMenu[catKey] = [...updatedMenu[catKey], newItem];

    // Update local state immediately!
    setMenu(updatedMenu);
    try {
      localStorage.setItem('nextcrm_menu', JSON.stringify(updatedMenu));
    } catch (_) {}

    try {
      if (db) {
        await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'config', 'menu'), { data: updatedMenu });
      }
      setNewProductForm({ category: 'pizzas', name: '', desc: '', price: '', isPortion: false, isMeter: false, hasToppings: false, maxToppings: 0 });
      setNewProductModal(false);
      showMessage(`¡Producto "${trimmedName}" agregado al menú con éxito!`, 'success');
    } catch (e: any) { 
      setNewProductForm({ category: 'pizzas', name: '', desc: '', price: '', isPortion: false, isMeter: false, hasToppings: false, maxToppings: 0 });
      setNewProductModal(false);
      showMessage(`¡Producto "${trimmedName}" guardado localmente!`, 'success');
    }
  };

  // Product Edit & Delete Handlers
  const handleOpenEditProduct = (catKey: string, item: MenuItem) => {
    setEditProductModal({
      isOpen: true,
      category: catKey,
      item,
      name: item.name,
      desc: item.desc || '',
      price: String(item.price),
      isPortion: !!item.isPortion,
      isMeter: !!item.isMeter,
      hasToppings: !!item.hasToppings,
      maxToppings: item.maxToppings || 4
    });
  };

  const handleSaveEditProduct = async () => {
    if (!editProductModal.item || !editProductModal.category) return;
    const { name, desc, price, category, isPortion, isMeter, hasToppings, maxToppings } = editProductModal;
    const trimmedName = name.trim();
    if (!trimmedName || !price) return showMessage("Complete nombre y precio", "error");

    // Check duplicate name on edit (excluding this item itself)
    const existsOther = allMenuItems.some(
      (it: MenuItem) => it.id !== editProductModal.item!.id && it.name.trim().toLowerCase() === trimmedName.toLowerCase()
    );
    if (existsOther) {
      return showMessage(`Ya existe otro producto llamado "${trimmedName}" en el menú.`, "error");
    }

    const oldCat = canonicalMenuCategory(editProductModal.category);
    const newCat = canonicalMenuCategory(category);
    const updatedMenu = { ...menu };

    // Remove from old category
    if (updatedMenu[oldCat]) {
      updatedMenu[oldCat] = updatedMenu[oldCat].filter(it => it.id !== editProductModal.item!.id);
    }

    // Updated item
    const updatedItem: MenuItem = {
      ...editProductModal.item,
      name: trimmedName,
      desc: desc.trim(),
      price: parseFloat(price) || 0,
      isPortion,
      isMeter,
      hasToppings,
      maxToppings: hasToppings ? (maxToppings || 4) : 0
    };

    if (!updatedMenu[newCat]) updatedMenu[newCat] = [];
    updatedMenu[newCat].push(updatedItem);

    // Update local state immediately!
    setMenu(updatedMenu);
    try {
      localStorage.setItem('nextcrm_menu', JSON.stringify(updatedMenu));
    } catch (_) {}

    try {
      if (db) {
        await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'config', 'menu'), { data: updatedMenu });
      }
      setEditProductModal({ isOpen: false, category: '', item: null, name: '', desc: '', price: '', isPortion: false, isMeter: false, hasToppings: false, maxToppings: 4 });
      showMessage(`¡Producto "${trimmedName}" actualizado en el menú!`, 'success');
    } catch (e: any) {
      setEditProductModal({ isOpen: false, category: '', item: null, name: '', desc: '', price: '', isPortion: false, isMeter: false, hasToppings: false, maxToppings: 4 });
      showMessage(`¡Producto "${trimmedName}" guardado localmente!`, 'success');
    }
  };

  const handleDeleteProduct = async (catKey: string, itemId: string) => {
    if (!window.confirm("¿Está seguro de eliminar este producto del menú?")) return;
    const cKey = canonicalMenuCategory(catKey);
    const updatedMenu = { ...menu };
    if (!updatedMenu[cKey]) return;
    updatedMenu[cKey] = updatedMenu[cKey].filter(it => it.id !== itemId);

    // Update local state immediately!
    setMenu(updatedMenu);
    try {
      localStorage.setItem('nextcrm_menu', JSON.stringify(updatedMenu));
    } catch (_) {}

    try {
      if (db) {
        await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'config', 'menu'), { data: updatedMenu });
      }
      setEditProductModal({ isOpen: false, category: '', item: null, name: '', desc: '', price: '', isPortion: false, isMeter: false, hasToppings: false, maxToppings: 4 });
      showMessage("Producto eliminado del menú correctamente", 'info');
    } catch (e: any) {
      showMessage("Producto eliminado localmente", 'info');
    }
  };

  // Sales History (Finished Orders) Handlers
  const handleOpenEditSale = (order: OrderData) => {
    if (!['admin', 'cajero'].includes(currentUser.role)) {
      showMessage("No tenés permiso para editar pedidos finalizados.", "error");
      return;
    }
    setEditSaleModal({
      isOpen: true,
      order,
      paymentMethod: order.paymentMethod || 'Efectivo',
      total: String(order.total || 0),
      tip: String(order.tip || 0),
      notes: order.notes || '',
      status: order.status || 'Finalizado'
    });
  };

  const handleSaveEditSale = async () => {
    if (!editSaleModal.order) return;
    const editedTotal = parseFloat(editSaleModal.total) || 0;
    const editedTip = parseFloat(editSaleModal.tip) || 0;
    const editedProcessor = getPaymentProcessorNet(editSaleModal.paymentMethod, editedTotal + editedTip);
    try {
      await updateDoc(doc(db, 'artifacts', appId, 'public', 'data', 'orders', editSaleModal.order.firestoreId), {
        paymentMethod: editSaleModal.paymentMethod,
        total: editedTotal,
        tip: editedTip,
        processorFeeProvider: editedProcessor.provider,
        processorFeeRate: editedProcessor.rate,
        processorFeeAmount: editedProcessor.feeAmount,
        processorNetAmount: editedProcessor.netAmount,
        notes: editSaleModal.notes,
        status: editSaleModal.status
      });
      await writeOrderAudit('PEDIDO_EDITADO_DESDE_FINALIZADOS', editSaleModal.order, {
        type: editSaleModal.order.type,
        ticketCode: getTicketCode(editSaleModal.order),
        paymentMethod: editSaleModal.paymentMethod,
        total: editedTotal,
        tip: editedTip,
        processorFeeRate: editedProcessor.rate,
        processorFeeAmount: editedProcessor.feeAmount,
        processorNetAmount: editedProcessor.netAmount,
        status: editSaleModal.status
      }, currentUser.role === 'cajero' || currentUser.role === 'mozo');
      setEditSaleModal({ isOpen: false, order: null, paymentMethod: 'Efectivo', total: '', tip: '0', notes: '', status: 'Finalizado' });
      showMessage("Venta actualizada correctamente");
    } catch (e: any) {
      showMessage("Error al actualizar venta: " + e.message, "error");
    }
  };

  const handleDeleteSale = async (firestoreId: string, orderId: string) => {
    const order = orders.find(o => o.firestoreId === firestoreId);
    if (!order) {
      showMessage(`No se encontró la comanda #${orderId}`, 'error');
      return;
    }
    requestDeleteOrder(order);
  };

  // Closed Session History Handlers
  const handleOpenEditSession = (session: SessionData) => {
    setEditSessionModal({
      isOpen: true,
      session,
      totalSales: String(session.totalSales || 0),
      finalCash: String(session.finalCash || 0),
      initialCash: String(session.initialCash || 0),
      totalTips: String(session.totalTips || 0),
      notes: session.notes || ''
    });
  };

  const handleSaveEditSession = async () => {
    if (!editSessionModal.session) return;
    try {
      await updateDoc(doc(db, 'artifacts', appId, 'public', 'data', 'sessions', editSessionModal.session.firestoreId), {
        totalSales: parseFloat(editSessionModal.totalSales) || 0,
        finalCash: parseFloat(editSessionModal.finalCash) || 0,
        initialCash: parseFloat(editSessionModal.initialCash) || 0,
        totalTips: parseFloat(editSessionModal.totalTips) || 0,
        notes: editSessionModal.notes
      });
      setEditSessionModal({ isOpen: false, session: null, totalSales: '', finalCash: '', initialCash: '', totalTips: '', notes: '' });
      showMessage("Registro de turno / caja actualizado");
    } catch (e: any) {
      showMessage("Error al actualizar turno: " + e.message, "error");
    }
  };

  const handleDeleteSession = async (firestoreId: string) => {
    requireAdminAuth("Eliminar Turno Archivado", async () => {
      if (!window.confirm("¿Está seguro de eliminar este registro de turno cerrado del historial?")) return;
      try {
        await deleteDoc(doc(db, 'artifacts', appId, 'public', 'data', 'sessions', firestoreId));
        showMessage("Turno de caja eliminado del historial");
      } catch (e: any) {
        showMessage("Error al eliminar turno: " + e.message, "error");
      }
    });
  };

  // Cash Adjustment in Open Register
  const handleSaveAdjustCash = async () => {
    if (!adjustCashModal.amount) return showMessage("Ingrese un monto válido", "error");
    const newAmount = parseFloat(adjustCashModal.amount);
    if (isNaN(newAmount)) return showMessage("Ingrese un monto válido", "error");
    try {
      await updateDoc(doc(db, 'artifacts', appId, 'public', 'data', 'config', 'register'), {
        currentCash: newAmount
      });
      setRegister(prev => ({ ...prev, currentCash: newAmount }));
      setAdjustCashModal({ isOpen: false, amount: '' });
      showMessage(`Efectivo en caja ajustado a $${newAmount}`);
    } catch (e: any) {
      showMessage("Error al ajustar caja: " + e.message, "error");
    }
  };

  
  const handleBatchImportOrders = async (importedOrders: Partial<OrderData>[]) => {
    if (!db) return;
    try {
      const ordersCol = collection(db, 'artifacts', appId, 'public', 'data', 'orders');
      for (const ord of importedOrders) {
        const orderPayload: any = {
          id: ord.id || `HIST-${Date.now().toString().slice(-4)}`,
          items: ord.items || [{ id: 'hist-1', name: (ord as any).itemsSummary || 'Pedido Histórico', price: ord.total || 0, finalPrice: ord.total || 0, quantity: 1 }],
          type: ord.type || 'Local',
          paymentMethod: ord.paymentMethod || 'Efectivo',
          total: ord.total || 0,
          status: 'Finalizado',
          createdAt: (ord as any).timestamp || Date.now(),
          client: {
            name: ord.client?.name || (ord as any).clientName || 'Consumidor Final',
            phone: ord.client?.phone || (ord as any).clientPhone || '',
            address: ord.client?.address || (ord as any).clientAddress || '',
            zone: ord.client?.zone || '',
          },
          notes: ord.notes || '',
        };
        await addDoc(ordersCol, orderPayload);
      }
      showMessage(`¡Se importaron ${importedOrders.length} pedidos históricos a la base de datos!`);
    } catch (err: any) {
      showMessage(`Error al importar: ${err.message}`, 'error');
    }
  };

  const handleBatchImportSessions = async (importedSessions: any[]) => {
    if (!db) return;
    try {
      const sessionsCol = collection(db, 'artifacts', appId, 'public', 'data', 'sessions');
      for (const sess of importedSessions) {
        await addDoc(sessionsCol, sess);
      }
      showMessage(`¡Se importaron ${importedSessions.length} turnos de caja al historial!`);
    } catch (err: any) {
      showMessage(`Error al importar turnos: ${err.message}`, 'error');
    }
  };

  const handleBatchImportMenu = async (importedMenu: Record<string, MenuItem[]>, replaceExisting: boolean) => {
    if (!db) return;
    try {
      const normalizeName = (value: string = '') =>
        value
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, ' ')
          .trim();

      const dedupe = (items: MenuItem[] = []) => {
        const seen = new Set<string>();
        const clean: MenuItem[] = [];
        let duplicates = 0;

        for (const item of items) {
          const key = normalizeName(item?.name || '');
          if (!key || seen.has(key)) {
            duplicates++;
            continue;
          }
          seen.add(key);
          clean.push(item);
        }
        return { clean, duplicates };
      };

      let finalMenu: Record<string, MenuItem[]> = {};
      let skippedDuplicates = 0;
      let importedCount = 0;

      if (replaceExisting) {
        for (const cat of Object.keys(importedMenu)) {
          const canonicalCat = canonicalMenuCategory(cat);
          const { clean, duplicates } = dedupe(importedMenu[cat] || []);
          skippedDuplicates += duplicates;

          if (!finalMenu[canonicalCat]) finalMenu[canonicalCat] = [];
          const existing = new Set(
            finalMenu[canonicalCat].map(i => normalizeName(i.name || ''))
          );

          const uniqueItems = clean.filter(item => {
            const key = normalizeName(item.name || '');
            if (!key || existing.has(key)) {
              skippedDuplicates++;
              return false;
            }
            existing.add(key);
            return true;
          });

          finalMenu[canonicalCat] = [...finalMenu[canonicalCat], ...uniqueItems];
          importedCount += uniqueItems.length;
        }
      } else {
        finalMenu = { ...menu };

        for (const cat of Object.keys(importedMenu)) {
          const canonicalCat = canonicalMenuCategory(cat);
          const current = finalMenu[canonicalCat] || [];
          const existing = new Set(current.map(i => normalizeName(i.name || '')));
          const { clean, duplicates } = dedupe(importedMenu[cat] || []);
          skippedDuplicates += duplicates;

          const newItems = clean.filter(item => {
            const key = normalizeName(item.name || '');
            if (!key || existing.has(key)) {
              skippedDuplicates++;
              return false;
            }
            existing.add(key);
            return true;
          });

          finalMenu[canonicalCat] = [...current, ...newItems];
          importedCount += newItems.length;
        }
      }

      await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'config', 'menu'), { data: finalMenu });
      setMenu(finalMenu);
      showMessage(
        skippedDuplicates > 0
          ? `Menú importado: ${importedCount} productos • ${skippedDuplicates} duplicados omitidos`
          : `Menú importado: ${importedCount} productos`,
        "success"
      );
    } catch (err: any) {
      showMessage(`Error al importar menú: ${err.message}`, 'error');
    }
  };

  const handleClearAllMenu = async () => {
    requireAdminAuth("Vaciar Completo", async () => {
      if (!window.confirm("¿Está seguro de que desea vaciar todo el menú?")) return;
      if (!db) return;
      try {
        await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'config', 'menu'), { data: {} });
        setMenu({});
        showMessage("El menú ha sido vaciado por completo");
      } catch (err: any) {
        showMessage(`Error al vaciar menú: ${err.message}`, 'error');
      }
    });
  };

  const handleRestoreDefaultMenu = async () => {
    requireAdminAuth("Restaurar Menú Sugerido", async () => {
      if (!window.confirm("¿Desea restaurar el menú con los productos clásicos de muestra?")) return;
      if (!db) return;
      try {
        await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'config', 'menu'), { data: DEFAULT_MENU });
        setMenu(DEFAULT_MENU);
        showMessage("Menú sugerido restaurado exitosamente");
      } catch (err: any) {
        showMessage(`Error al restaurar menú: ${err.message}`, 'error');
      }
    });
  };

  const handleBatchImportStock = async (importedItems: Partial<StockItem>[], replaceExisting: boolean) => {
    if (!db) return;
    try {
      if (replaceExisting) {
        for (const item of stockItems) {
          if (item.firestoreId) {
            await deleteDoc(doc(db, 'artifacts', appId, 'public', 'data', 'stockItems', item.firestoreId));
          }
        }
      }

      const col = collection(db, 'artifacts', appId, 'public', 'data', 'stockItems');
      for (const item of importedItems) {
        await addDoc(col, {
          name: item.name || 'Artículo',
          category: item.category || 'Otros',
          unit: item.unit || 'Unidades'
        });
      }
      showMessage(`¡Se importaron ${importedItems.length} artículos de stock!`);
    } catch (err: any) {
      showMessage(`Error al importar stock: ${err.message}`, 'error');
    }
  };

  const handleClearAllStock = async () => {
    requireAdminAuth("Vaciar Inventario / Stock", async () => {
      if (!window.confirm("¿Está seguro de que desea eliminar todos los artículos de inventario / stock?")) return;
      if (!db) return;
      try {
        for (const item of stockItems) {
          if (item.firestoreId) {
            await deleteDoc(doc(db, 'artifacts', appId, 'public', 'data', 'stockItems', item.firestoreId));
          }
        }
        setStockItems([]);
        showMessage("Inventario de stock vaciado por completo");
      } catch (err: any) {
        showMessage(`Error al vaciar stock: ${err.message}`, 'error');
      }
    });
  };

  const handleClearAllOrders = async () => {
    requireAdminAuth("Vaciar Todos los Pedidos / Comandas", async () => {
      if (!window.confirm("¿Está seguro de que desea vaciar todos los pedidos activos y finalizados (KDS, Comandas, Reportes)?")) return;
      if (!db) return;
      try {
        for (const ord of orders) {
          if (ord.firestoreId) {
            await deleteDoc(doc(db, 'artifacts', appId, 'public', 'data', 'orders', ord.firestoreId));
          }
        }
        setOrders([]);
        showMessage("Todos los pedidos y reportes de comandas han sido vaciados");
      } catch (err: any) {
        showMessage(`Error al vaciar pedidos: ${err.message}`, 'error');
      }
    });
  };

  const handleClearAllFinishedOrders = async () => {
    requireAdminAuth("Vaciar Comandas Finalizadas", async () => {
      const finished = orders.filter(o => o.status === 'Finalizado');
      if (finished.length === 0) return showMessage("No hay pedidos finalizados para eliminar", "info");
      if (!window.confirm(`¿Está seguro de eliminar TODOS los ${finished.length} pedidos finalizados?`)) return;
      if (!db) return;
      try {
        for (const ord of finished) {
          if (ord.firestoreId) {
            await deleteDoc(doc(db, 'artifacts', appId, 'public', 'data', 'orders', ord.firestoreId));
          }
        }
        setOrders(prev => prev.filter(o => o.status !== 'Finalizado'));
        setSelectedFinishedOrders([]);
        showMessage(`Se eliminaron ${finished.length} pedidos finalizados`);
      } catch (e: any) {
        showMessage(`Error al eliminar pedidos: ${e.message}`, 'error');
      }
    });
  };

  const handleDeleteSelectedFinishedOrders = async () => {
    requireAdminAuth("Eliminar Comandas Seleccionadas", async () => {
      if (selectedFinishedOrders.length === 0) return showMessage("Seleccione al menos una comanda para eliminar", "info");
      if (!window.confirm(`¿Está seguro de eliminar las ${selectedFinishedOrders.length} comandas seleccionadas?`)) return;
      if (!db) return;
      try {
        for (const id of selectedFinishedOrders) {
          await deleteDoc(doc(db, 'artifacts', appId, 'public', 'data', 'orders', id));
        }
        setOrders(prev => prev.filter(o => !selectedFinishedOrders.includes(o.firestoreId)));
        setSelectedFinishedOrders([]);
        showMessage(`Se eliminaron ${selectedFinishedOrders.length} comandas`);
      } catch (e: any) {
        showMessage(`Error al eliminar: ${e.message}`, 'error');
      }
    });
  };

  const handleClearAllHistory = async () => {
    requireAdminAuth("Vaciar Historial de Turnos", async () => {
      if (!window.confirm("¿Está seguro de que desea vaciar todo el historial de turnos de caja cerrados?")) return;
      if (!db) return;
      try {
        for (const sess of sessions) {
          if (sess.firestoreId) {
            await deleteDoc(doc(db, 'artifacts', appId, 'public', 'data', 'sessions', sess.firestoreId));
          }
        }
        setSessions([]);
        setSelectedSessionIds([]);
        showMessage("Historial de turnos vaciado por completo");
      } catch (err: any) {
        showMessage(`Error al vaciar historial: ${err.message}`, 'error');
      }
    });
  };

  const handleDeleteSelectedSessions = async () => {
    requireAdminAuth("Eliminar Turnos de Caja Seleccionados", async () => {
      if (selectedSessionIds.length === 0) return showMessage("Seleccione al menos un turno para eliminar", "info");
      if (!window.confirm(`¿Está seguro de eliminar los ${selectedSessionIds.length} turnos seleccionados del historial?`)) return;
      if (!db) return;
      try {
        for (const id of selectedSessionIds) {
          await deleteDoc(doc(db, 'artifacts', appId, 'public', 'data', 'sessions', id));
        }
        setSessions(prev => prev.filter(s => !selectedSessionIds.includes(s.firestoreId)));
        setSelectedSessionIds([]);
        showMessage(`Se eliminaron ${selectedSessionIds.length} turnos de caja`);
      } catch (e: any) {
        showMessage(`Error al eliminar: ${e.message}`, 'error');
      }
    });
  };

  const handleClearRegister = async () => {
    requireAdminAuth("Restablecer Arqueo de Caja", async () => {
      if (!window.confirm("¿Desea restablecer el arqueo a caja cerrada en $0?")) return;
      if (!db) return;
      try {
        await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'config', 'register'), {
          isOpen: false,
          initialCash: 0,
          currentCash: 0,
          sessionId: null,
          currentStock: {},
          initialStock: {}
        });
        setRegister({
          isOpen: false,
          initialCash: 0,
          currentCash: 0,
          sessionId: null,
          isLoaded: true,
          currentStock: {},
          initialStock: {}
        });
        showMessage("Arqueo restablecido a caja cerrada en $0");
      } catch (err: any) {
        showMessage(`Error al restablecer arqueo: ${err.message}`, 'error');
      }
    });
  };

  const handleFullSystemReset = async () => {
    requireAdminAuth("REINICIO TOTAL DEL SISTEMA", async () => {
      if (!window.confirm("⚠️ ¿ESTÁ SEGURO DE REINICIAR TODO EL SISTEMA DE CERO?\n\nEsta acción vaciará:\n- KDS y comandas\n- Pedidos finalizados y reportes\n- Menú y productos\n- Artículos de stock\n- Directorio de clientes\n- Historial de turnos\n- Arqueo de caja\n\nTodo quedará en blanco listo para importar desde cero.")) return;
      if (!db) return;

    try {
      // 1. Clear orders
      for (const ord of orders) {
        if (ord.firestoreId) {
          await deleteDoc(doc(db, 'artifacts', appId, 'public', 'data', 'orders', ord.firestoreId));
        }
      }
      setOrders([]);

      // 2. Clear sessions
      for (const sess of sessions) {
        if (sess.firestoreId) {
          await deleteDoc(doc(db, 'artifacts', appId, 'public', 'data', 'sessions', sess.firestoreId));
        }
      }
      setSessions([]);

      // 3. Clear clients
      for (const c of clients) {
        if (c.firestoreId) {
          await deleteDoc(doc(db, 'artifacts', appId, 'public', 'data', 'clients', c.firestoreId));
        }
      }
      setClients([]);

      // 4. Clear stock
      for (const s of stockItems) {
        if (s.firestoreId) {
          await deleteDoc(doc(db, 'artifacts', appId, 'public', 'data', 'stockItems', s.firestoreId));
        }
      }
      setStockItems([]);

      // 5. Reset menu
      await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'config', 'menu'), { data: {} });
      setMenu({});

      // 6. Reset register
      await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'config', 'register'), {
        isOpen: false,
        initialCash: 0,
        currentCash: 0,
        sessionId: null,
        currentStock: {},
        initialStock: {}
      });
      setRegister({
        isOpen: false,
        initialCash: 0,
        currentCash: 0,
        sessionId: null,
        isLoaded: true,
        currentStock: {},
        initialStock: {}
      });

      showMessage("✅ ¡Sistema reiniciado por completo! Todo listo y limpio para importar.", "info");
    } catch (err: any) {
      showMessage(`Error en reinicio: ${err.message}`, 'error');
    }
  });
};

  const kitchenOrders = orders.filter(o => o.status === 'Preparando' && !o.isArchived);
  const scheduledOrders = kitchenOrders.filter(o => o.isScheduled && o.scheduledTime && o.scheduledTime > Date.now());
  const normalAndDelayed = kitchenOrders.filter(o => !o.isScheduled || (o.scheduledTime && o.scheduledTime <= Date.now()));
  const delayedOrders = normalAndDelayed.filter(o => Math.floor((Date.now() - o.createdAt) / 60000) >= (WARNING_THRESHOLDS[o.type] || [30])[0]);
  const normalOrders = normalAndDelayed.filter(o => !delayedOrders.includes(o));

  return (
    <div className="pizzeria-shell fixed inset-0 min-h-[100dvh] flex flex-col bg-[#040108] font-sans text-slate-100 overflow-hidden">
      {uiMessage && (
        <div className={`fixed top-[max(1rem,env(safe-area-inset-top))] left-1/2 -translate-x-1/2 z-[1000] max-w-[calc(100vw-1rem)] px-4 sm:px-8 py-3 text-center text-white rounded-2xl sm:rounded-full font-black text-[10px] sm:text-xs uppercase shadow-2xl animate-in slide-in-from-top-4 ${uiMessage.type === 'error' ? 'bg-red-600' : 'bg-slate-900 border border-purple-500/40 text-purple-300'}`}>
          {uiMessage.text}
        </div>
      )}

      {/* Lock screen overlay if register closed (allow 'cash' & 'stock' tabs so user can see or open shift) */}
      {register.isLoaded && !register.isOpen && activeTab !== 'cash' && activeTab !== 'stock' && (
        <div className="fixed inset-0 z-[9995] bg-[#040108]/90 backdrop-blur-md flex items-center justify-center p-4">
             <div className="bg-[#0c061a] p-6 sm:p-8 rounded-[40px] max-w-lg w-full shadow-2xl text-center space-y-4 border-2 border-purple-500/40 text-slate-100 animate-in zoom-in-95 max-h-[92vh] overflow-y-auto no-scrollbar">
                 <div className="w-14 h-14 bg-purple-950/80 text-purple-300 rounded-2xl flex items-center justify-center mx-auto border-2 border-purple-500/50 shadow-inner">
                   <Icon name="account_balance_wallet" size={28} />
                 </div>
                 <div>
                   <h2 className="text-2xl font-black uppercase text-white tracking-tight">Apertura de Caja y Turno</h2>
                   <p className="text-xs font-bold text-slate-400 mt-1">
                     Ingresa el efectivo inicial obligatorio. El stock inicial es opcional.
                   </p>
                 </div>

                 {/* 1. Input de Efectivo Inicial Obligatorio y Presets */}
                 <div className="bg-[#06020e] p-4 rounded-2xl border border-purple-500/30 text-left space-y-2.5">
                   <label className="text-[11px] font-black uppercase text-purple-300 flex items-center justify-between">
                     <span className="flex items-center gap-1.5">
                       <Icon name="monetization_on" size={15} className="text-emerald-400"/> 1. Efectivo Inicial en Caja ($) *
                     </span>
                     <span className="text-[9px] text-emerald-400 font-bold lowercase">requisito obligatorio</span>
                   </label>
                   <input
                     type="number"
                     placeholder="0"
                     value={initialCashInput}
                     onChange={e => setInitialCashInput(e.target.value)}
                     className="w-full p-3 bg-[#0d061c] border-2 border-purple-500/40 text-purple-200 rounded-xl text-2xl font-black text-center outline-none focus:border-purple-400 font-mono"
                     min="0"
                     required
                   />
                   <div className="flex gap-1.5 flex-wrap justify-center pt-1">
                     {[0, 1000, 2000, 3000, 5000].map(val => (
                       <button
                         key={val}
                         type="button"
                         onClick={() => setInitialCashInput(val.toString())}
                         className={`px-3 py-1 rounded-xl text-[11px] font-black uppercase border transition-all cursor-pointer ${
                           (initialCashInput === val.toString()) || (val === 0 && initialCashInput === '')
                             ? 'bg-purple-600 text-slate-950 border-purple-400 shadow-md'
                             : 'bg-[#160829] text-purple-300 border-purple-500/30 hover:bg-[#220c40]'
                         }`}
                       >
                         ${val}
                       </button>
                     ))}
                   </div>
                 </div>

                 {/* 2. Cantidades de Stock Inicial (Opcional) */}
                 {stockItems.length > 0 && (
                   <div className="bg-[#06020e] p-4 rounded-2xl border border-purple-500/20 text-left space-y-2">
                     <div className="flex items-center justify-between">
                       <label className="text-[10px] font-black uppercase text-slate-300 flex items-center gap-1.5">
                         <Icon name="inventory_2" size={10} className="text-purple-400" />
                         2. Cantidades de Stock Inicial (Opcional)
                       </label>
                       <span className="text-[9px] text-slate-500 font-bold lowercase">
                         {stockItems.length} insumos
                       </span>
                     </div>
                     <p className="text-[10px] text-slate-400 leading-tight">
                       Si deseas registrar stock inicial ahora, ingresa las cantidades abajo. Si no, quedarán en 0.
                     </p>

                     <div className="max-h-40 overflow-y-auto space-y-1.5 pr-1 no-scrollbar pt-1">
                       {stockItems.map(item => {
                         const currentVal = initialStockInput[item.firestoreId] ?? '';
                         return (
                           <div
                             key={item.firestoreId}
                             className="flex items-center justify-between gap-2 p-2 bg-[#0b0518] rounded-xl border border-purple-500/15"
                           >
                             <div className="min-w-0 flex-1">
                               <div className="text-xs font-black uppercase text-white truncate">{item.name}</div>
                               <div className="text-[9px] text-purple-400 uppercase font-bold">{item.category} • {getItemUnit(item)}</div>
                             </div>
                             <input
                               type="number"
                               placeholder="0"
                               value={currentVal}
                               onChange={e => setInitialStockInput({ ...initialStockInput, [item.firestoreId]: e.target.value })}
                               className="w-20 p-1.5 bg-[#040108] border border-purple-500/30 text-purple-200 rounded-lg text-xs font-mono font-black text-center outline-none focus:border-purple-400"
                               min="0"
                             />
                           </div>
                         );
                       })}
                     </div>
                   </div>
                 )}

                 {/* Botones de Apertura */}
                 <div className="pt-1">
                   <button 
                     type="button"
                     onClick={() => handleOpenRegister(false)} 
                     className="w-full py-4 bg-gradient-to-r from-purple-600 via-indigo-600 to-purple-600 hover:from-purple-500 hover:to-indigo-500 text-white rounded-2xl font-black uppercase text-xs shadow-lg shadow-purple-600/40 transition-all flex items-center justify-center gap-2 cursor-pointer"
                   >
                     <Icon name="bolt" size={18} />
                     <span>Abrir Caja y Habilitar Turno (${initialCashInput || 0})</span>
                   </button>
                 </div>
             </div>
        </div>
      )}

      {/* NEXT CRM Login Screen with 4-Tier Security Roles & Smart Auto-Detection */}
      {!isAuthenticated && (
        <div className="pizzeria-login-backdrop fixed inset-0 z-[10000] bg-[#040108] flex items-center justify-center p-4 min-h-screen">
          <div className="relative max-w-[460px] w-full bg-[#080212] border-2 border-purple-500/40 rounded-[40px] p-7 sm:p-9 shadow-2xl shadow-purple-950/80 space-y-5 text-slate-100 text-center animate-in zoom-in-95">
            {/* NEXT CRM Branding - Perfectly Centered */}
            <div className="flex flex-col items-center justify-center space-y-2.5">
              <div className="flex items-center justify-center gap-3.5">
                <div className="w-14 h-14 rounded-2xl bg-gradient-to-tr from-purple-600 via-indigo-600 to-cyan-400 p-[2px] shadow-lg shadow-purple-600/40 shrink-0">
                  <div className="w-full h-full bg-[#080212] rounded-[14px] flex items-center justify-center">
                    <svg className="w-7 h-7 text-purple-300" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M12 2L2 7l10 5 10-5-10-5z" />
                      <path d="M2 17l10 5 10-5" />
                      <path d="M2 12l10 5 10-5" />
                    </svg>
                  </div>
                </div>
                <div className="text-left">
                  <div className="text-2xl font-black tracking-widest text-transparent bg-clip-text bg-gradient-to-r from-purple-300 via-white to-cyan-300 uppercase">
                    NEXT CRM
                  </div>
                  <div className="text-[10px] font-black uppercase text-purple-400 tracking-wider">
                    PUNTO DE VENTA • EL ÁRBOL
                  </div>
                </div>
              </div>
              <p className="text-xs font-bold text-slate-400 text-center max-w-[320px] leading-relaxed">
                Reconocimiento automático de permisos por correo o usuario
              </p>
            </div>

            {/* Quick Helper Selectors (Optional) */}
            <div className="grid grid-cols-4 gap-1.5 pt-1">
              {[
                { id: 'admin', label: 'Dueño', icon: 'admin_panel_settings', color: 'border-purple-500/30 bg-purple-950/30 text-purple-300' },
                { id: 'cajera1', label: 'Cajera', icon: 'point_of_sale', color: 'border-cyan-500/30 bg-cyan-950/20 text-cyan-300' },
                { id: 'mozo1', label: 'Mozo', icon: 'table_restaurant', color: 'border-indigo-500/30 bg-indigo-950/20 text-indigo-300' },
                { id: 'delivery1', label: 'Delivery', icon: 'two_wheeler', color: 'border-amber-500/30 bg-amber-950/20 text-amber-300' }
              ].map(r => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => {
                    setLoginUsername(r.id);
                    setLoginPassword('');
                    setLoginError('');
                  }}
                  className={`p-2 rounded-2xl border flex flex-col items-center justify-center gap-1 transition-all cursor-pointer ${
                    loginUsername.toLowerCase() === r.id
                      ? 'border-purple-400 bg-purple-600 text-slate-950 font-black shadow-lg shadow-purple-600/30'
                      : `${r.color} hover:bg-white/5`
                  }`}
                >
                  <Icon name={r.icon} size={17} />
                  <span className="text-[9px] font-black uppercase tracking-tight truncate w-full">{r.label}</span>
                </button>
              ))}
            </div>

            <form onSubmit={async (e) => {
              e.preventDefault();
              const u = loginUsername.trim();
              const p = loginPassword.trim();

              if (!u || !p) {
                setLoginError('Por favor ingresa tu usuario o correo y contraseña');
                return;
              }

              setLoginLoading(true);
              setLoginError('');

              let firebaseAuthSuccess = false;

              // 1. Direct Firebase Auth (if credentials contain an email '@' or Firebase user)
              if (auth && u.includes('@')) {
                try {
                  const userCredential = await signInWithEmailAndPassword(auth, u, p);
                  if (userCredential.user) {
                    firebaseAuthSuccess = true;
                    setUser(userCredential.user);
                  }
                } catch (firebaseErr: any) {
                  console.warn("Intento Firebase Auth:", firebaseErr.code);
                  if (
                    firebaseErr.code === 'auth/wrong-password' || 
                    firebaseErr.code === 'auth/invalid-credential' || 
                    firebaseErr.code === 'auth/user-not-found' ||
                    firebaseErr.code === 'auth/invalid-email'
                  ) {
                    setLoginError('Correo o contraseña incorrectos en Firebase');
                    setLoginLoading(false);
                    return;
                  }
                }
              }

              // 2. Role detection from email or username
              const detected = detectRoleFromIdentity(u);

              // 3. Password check if not authenticated via Firebase email
              if (!firebaseAuthSuccess) {
                if (detected.role === 'admin') {
                  const validAdminPass = ['admin', 'admin123', '1234', 'arbol2025', 'elarbol', 'pizzeria'];
                  // Accept known admin passwords or any custom password with 3+ characters
                  if (!validAdminPass.includes(p.toLowerCase()) && p.length < 3) {
                    setLoginError('Contraseña incorrecta');
                    setLoginLoading(false);
                    return;
                  }
                } else if (p.length < 2) {
                  setLoginError('La contraseña debe tener al menos 2 caracteres');
                  setLoginLoading(false);
                  return;
                }
              }

              const sessionObj = {
                username: u,
                role: detected.role,
                displayName: detected.displayName
              };

              setCurrentUser(sessionObj);
              setIsAuthenticated(true);
              localStorage.setItem('nextcrm_auth', 'true');
              localStorage.setItem('nextcrm_user', sessionObj.username);
              localStorage.setItem('nextcrm_role', sessionObj.role);
              setLoginError('');
              setLoginLoading(false);

              try {
                const savedTab = localStorage.getItem(`nextcrm_active_tab_${sessionObj.username}`);
                const savedCategory = localStorage.getItem(`nextcrm_active_category_${sessionObj.username}`);
                setActiveTab(savedTab || (detected.role === 'delivery' ? 'ready' : 'pos'));
                setActiveCategory(savedCategory || 'TODOS');
              } catch {
                setActiveTab(detected.role === 'delivery' ? 'ready' : 'pos');
                setActiveCategory('TODOS');
              }
              setPosStep(1);

              showMessage(`¡Bienvenido/a ${detected.displayName}!`, 'success');
            }} className="space-y-4 pt-1">
              {loginError && (
                <div className="p-3 bg-red-950/70 border border-red-500/50 rounded-2xl text-xs font-black text-red-200 text-center uppercase tracking-wider">
                  {loginError}
                </div>
              )}

              <div className="space-y-2">
                <label className="text-[11px] font-black uppercase tracking-wider text-purple-300 flex items-center justify-center gap-1.5 text-center">
                  <Icon name="person" size={15} className="text-purple-400" /> USUARIO O CORREO ELECTRÓNICO
                </label>
                <input
                  type="text"
                  placeholder="Tu correo electrónico o usuario (ej: admin, mozo1...)"
                  value={loginUsername}
                  onChange={e => setLoginUsername(e.target.value)}
                  style={{ textAlign: 'center' }}
                  className="w-full p-3.5 bg-[#040108] border-2 border-purple-500/30 focus:border-purple-400 rounded-2xl text-sm font-black text-center placeholder:text-center text-white outline-none tracking-wider transition-all focus:shadow-lg focus:shadow-purple-900/30 placeholder:text-slate-600"
                  required
                />
              </div>

              <div className="space-y-2">
                <label className="text-[11px] font-black uppercase tracking-wider text-purple-300 flex items-center justify-center gap-1.5 text-center">
                  <Icon name="lock" size={15} className="text-purple-400" /> CONTRASEÑA
                </label>
                <input
                  type="password"
                  placeholder="Tu contraseña de acceso"
                  value={loginPassword}
                  onChange={e => setLoginPassword(e.target.value)}
                  style={{ textAlign: 'center' }}
                  className="w-full p-3.5 bg-[#040108] border-2 border-purple-500/30 focus:border-purple-400 rounded-2xl text-sm font-black text-center placeholder:text-center text-white outline-none tracking-wider transition-all focus:shadow-lg focus:shadow-purple-900/30 placeholder:text-slate-600"
                  required
                />
              </div>

              <button
                type="submit"
                disabled={loginLoading}
                className="w-full py-4 bg-gradient-to-r from-purple-600 via-indigo-600 to-purple-600 hover:from-purple-500 hover:to-indigo-500 text-white rounded-2xl font-black uppercase text-xs tracking-wider shadow-lg shadow-purple-600/40 transition-all flex items-center justify-center gap-2 cursor-pointer mt-3 hover:scale-[1.02] active:scale-98 disabled:opacity-50"
              >
                {loginLoading ? (
                  <>
                    <Icon name="sync" size={16} className="animate-spin" />
                    <span>VERIFICANDO CREDENCIALES...</span>
                  </>
                ) : (
                  <>
                    <Icon name="login" size={16} />
                    <span>INGRESAR A NEXT CRM</span>
                  </>
                )}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Header - Deluxe Lila, White & Black Edition with RBAC Role Indicator */}
      <header className="pizzeria-header min-h-14 md:min-h-[96px] bg-[#040108] border-b border-purple-500/20 text-white flex flex-wrap md:grid md:grid-cols-[auto_minmax(0,1fr)] md:grid-rows-[44px_44px] items-center px-2 sm:px-3 py-1.5 md:py-1 shrink-0 shadow-lg z-50 gap-1.5 sm:gap-2 md:gap-x-3 md:gap-y-1">
        <div className="w-auto md:w-[170px] flex items-center gap-1.5 shrink-0 pr-1 md:pr-3 border-r-0 md:border-r border-purple-500/20 md:col-start-1 md:row-start-1">
          <div className="w-7 h-7 rounded-lg border border-purple-500/50 bg-[#0d061c] flex items-center justify-center font-black text-xs text-purple-300 shadow-xs">
            N
          </div>
          <div className="font-black text-[11px] tracking-wider uppercase flex items-center gap-1">
            <span className="text-white font-extrabold hidden sm:inline">EL ÁRBOL</span>
            <span className="text-[7.5px] bg-purple-950 text-purple-300 px-1 py-0.2 rounded font-black tracking-widest border border-purple-500/40">PIZZERÍA</span>
          </div>
        </div>

        {/* Navegación principal por módulos: centrada respecto de toda la pantalla */}
        <div className="order-3 md:order-none w-full md:w-full flex-1 min-w-0 flex items-center justify-center overflow-hidden md:col-span-2 md:row-start-2">
          <nav className="grid grid-cols-4 w-full max-w-[760px] items-center justify-center gap-1.5">
            {[
              {id: 'pos', label: 'Toma de Pedido', icon: 'point_of_sale', roles: ['admin', 'cajero', 'mozo']},
              {id: 'kitchen', label: 'KDS', icon: 'tv', count: badges.kitchen, roles: ['admin', 'cajero', 'mozo']},
              {id: 'ready', label: 'Pedidos Prontos', icon: 'task_alt', count: badges.ready, roles: ['admin', 'cajero', 'mozo', 'delivery']},
              {id: 'management', label: 'Gestión', icon: 'dashboard', roles: ['admin', 'cajero', 'delivery']}
            ].filter(tab => tab.roles.includes(currentUser.role)).map(tab => {
              const isActive = activeTab === tab.id;
              const rawCount = tab.count !== undefined ? tab.count : 0;
              const activeCount = rawCount;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    if (tab.id === 'pos') {
                      setActiveCategory('TODOS');
                      setPosStep(1);
                      setPosHomeResetKey(prev => prev + 1);
                    }
                    setActiveTab(tab.id);
                  }}
                  className={`relative min-w-0 px-2.5 h-10 rounded-xl flex items-center justify-center gap-1.5 font-black text-[10.5px] uppercase transition-all cursor-pointer whitespace-nowrap ${
                    isActive
                      ? 'bg-[#180930] text-purple-100 border border-purple-400 shadow-md shadow-purple-950/40 ring-1 ring-purple-400/30'
                      : 'text-slate-300 hover:text-white bg-[#090313] hover:bg-purple-950/60 border border-purple-500/15'
                  }`}
                >
                  {activeCount > 0 && (
                    <span className="absolute top-0 right-0 bg-red-600 text-white text-[8px] font-black min-w-[18px] h-[18px] px-1 rounded-full flex items-center justify-center shadow-md shadow-red-950/60 ring-2 ring-[#090313] z-20">
                      {activeCount}
                    </span>
                  )}
                  <Icon name={tab.icon} size={15}/>
                  <span className="whitespace-nowrap">{tab.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="contents md:flex md:items-center md:justify-end md:gap-1.5 md:min-w-0 md:w-full md:col-start-2 md:row-start-1">
        {/* Buscador global: productos y pedidos, visible en todos los módulos */}
        <div className="mobile-header-search order-4 md:order-none relative w-full md:w-[260px] xl:w-[320px] shrink-0">
          <Icon name="search" size={10} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-purple-400 pointer-events-none"/>
          <input
            type="text"
            value={globalSearch}
            onChange={e => setGlobalSearch(e.target.value)}
            placeholder="Buscar producto o pedido..."
            className="w-full h-9 pl-8 pr-7 rounded-lg bg-[#090313] border border-purple-500/25 text-[9.5px] font-black text-white placeholder:text-slate-500 outline-none focus:border-purple-400 focus:ring-1 focus:ring-purple-500/30"
          />
          {globalSearch && (
            <button
              type="button"
              onClick={() => setGlobalSearch('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 w-6 h-6 rounded-lg text-slate-400 hover:text-white hover:bg-white/5 flex items-center justify-center cursor-pointer"
              title="Limpiar búsqueda"
            >
              <Icon name="close" size={13}/>
            </button>
          )}

          {globalSearch.trim() && (
            <div className="absolute top-11 right-0 z-[500] w-[calc(100vw-1rem)] sm:w-[520px] max-w-none sm:max-w-[82vw] max-h-[70dvh] overflow-y-auto custom-dark-scrollbar bg-[#080314] border border-purple-500/35 rounded-[18px] sm:rounded-[22px] shadow-2xl shadow-black/70 p-2">
              <div className="px-2 py-1.5 flex items-center justify-between">
                <span className="text-[9px] font-black uppercase tracking-wider text-purple-300">Resultados</span>
                <span className="text-[9px] font-bold text-slate-500">
                  {globalSearchResults.products.length} productos · {globalSearchResults.orders.length} pedidos
                </span>
              </div>

              {globalSearchResults.products.length > 0 && (
                <div className="space-y-1 mb-2">
                  <div className="px-2 pt-1 text-[8px] font-black uppercase tracking-[0.18em] text-slate-500">Productos</div>
                  {globalSearchResults.products.map(({ item, category }) => {
                    const requiresConfig = !!item.hasToppings || !!item.isMeter;

                    return (
                      <button
                        key={`${category}-${item.id}`}
                        type="button"
                        onClick={() => {
                          setActiveTab('pos');
                          setActiveCategory('TODOS');

                          if (requiresConfig) {
                            setToppingModal({
                              isOpen: true,
                              item,
                              selectedToppings: [],
                              quantity: 1
                            });
                          } else {
                            addToCart(item, []);
                            showMessage(`${item.name} agregado al pedido`, 'success');
                          }

                          setGlobalSearch('');
                        }}
                        className="w-full min-h-12 px-3 py-2 rounded-xl hover:bg-purple-950/50 border border-transparent hover:border-purple-500/20 flex items-center justify-between gap-3 text-left cursor-pointer group"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="text-[11px] font-black uppercase text-white truncate">{item.name}</div>
                          <div className="text-[8px] font-bold uppercase text-slate-500">{category}</div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <div className="font-mono font-black text-emerald-300">${item.price}</div>
                          <span className="h-7 px-2 rounded-lg bg-purple-600/20 border border-purple-500/35 text-purple-200 group-hover:bg-purple-600 group-hover:text-white text-[8px] font-black uppercase flex items-center gap-1">
                            <Icon name={requiresConfig ? 'tune' : 'add'} size={10}/>
                            {requiresConfig ? 'Elegir' : 'Agregar'}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {globalSearchResults.orders.length > 0 && (
                <div className="space-y-1">
                  <div className="px-2 pt-1 text-[8px] font-black uppercase tracking-[0.18em] text-slate-500">Pedidos</div>
                  {globalSearchResults.orders.map(order => (
                    <button
                      key={order.firestoreId || order.id}
                      type="button"
                      onClick={() => {
                        const type = String(order.type || '').trim().toLowerCase();
                        if (order.status === 'Preparando') {
                          setActiveTab('kitchen');
                        } else if (order.status === 'Listo' && ['local','mostrador','retiro','mesa','salon','salón','mesas','envío','envio','delivery'].includes(type)) {
                          setActiveTab('ready');
                        } else if (order.status === 'Finalizado') {
                          setFinishedFilter(prev => ({ ...prev, search: order.id }));
                          setActiveTab('finished');
                        } else if (['web','pedido web'].includes(type)) {
                          setActiveTab('web');
                        } else {
                          setActiveTab('ready');
                        }
                        setGlobalSearch('');
                      }}
                      className="w-full min-h-14 px-3 py-2 rounded-xl hover:bg-purple-950/50 border border-transparent hover:border-purple-500/20 flex items-center justify-between gap-3 text-left cursor-pointer"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] font-black text-white">#{order.id}</span>
                          <span className="text-[8px] font-black uppercase px-1.5 py-0.5 rounded-md bg-purple-950 text-purple-300 border border-purple-500/25">{order.status}</span>
                        </div>
                        <div className="text-[9px] font-bold text-slate-400 truncate mt-0.5">
                          {order.client?.name || order.type || 'Pedido'} · {(order.items || []).map(i => i.name).join(', ')}
                        </div>
                      </div>
                      <div className="font-mono font-black text-emerald-300 shrink-0">${(order.total || 0) + (order.tip || 0)}</div>
                    </button>
                  ))}
                </div>
              )}

              {globalSearchResults.products.length === 0 && globalSearchResults.orders.length === 0 && (
                <div className="py-8 text-center">
                  <Icon name="search_off" size={30} className="mx-auto text-slate-600"/>
                  <div className="mt-2 text-[10px] font-black uppercase text-slate-500">Sin resultados</div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Faltantes operativos: acceso directo desde el header */}
        {['admin', 'cajero', 'mozo'].includes(currentUser.role) && (
          <button
            type="button"
            onClick={() => setShortageModalOpen(true)}
            className="relative h-9 px-2.5 rounded-lg bg-amber-950/50 hover:bg-amber-900/60 border border-amber-500/35 text-amber-200 font-black uppercase text-[8.5px] flex items-center gap-1.5 shrink-0"
            title="Marcar ingredientes faltantes y alertar/bloquear productos afectados"
          >
            <Icon name="warning" size={13}/>
            <span className="hidden xl:inline">Faltantes</span>
            {menuShortages.filter(r => r.active).length > 0 && (
              <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-amber-400 text-black text-[8px] flex items-center justify-center">
                {menuShortages.filter(r => r.active).length}
              </span>
            )}
          </button>
        )}

        {lowStockAlerts.length > 0 && ['admin', 'cajero'].includes(currentUser.role) && (
          <button
            type="button"
            onClick={openStockAlert}
            className="h-9 px-2 2xl:px-2.5 rounded-lg bg-red-950/70 hover:bg-red-900/80 border border-red-500/60 text-red-200 font-black uppercase text-[8.5px] flex items-center gap-1.5 shrink-0"
            title="Stock bajo: abrir advertencia"
          >
            <Icon name="inventory_2" size={13}/>
            <span className="hidden xl:inline">Stock bajo</span>
            <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white text-[8px] flex items-center justify-center animate-pulse">
              {lowStockAlerts.length}
            </span>
          </button>
        )}

        {/* Fecha y hora en vivo */}
        <div className="hidden xl:flex items-center gap-2 shrink-0 px-2.5 h-10 rounded-xl bg-[#090313] border border-purple-500/25">
          <Icon name="schedule" size={16} className="text-purple-300"/>
          <div className="leading-none min-w-[74px]">
            <div className="text-[12px] font-black text-white tracking-wide">{formattedTime}</div>
            <div className="text-[8px] font-semibold text-slate-400 mt-1">{formattedDate}</div>
          </div>
        </div>

        {/* User Role Badge & Logout */}
        <div className="order-1 md:order-none ml-auto md:ml-0 flex items-center gap-1.5 shrink-0 pl-2 border-l border-purple-500/20 bg-[#040108] z-30">
          {currentUser.role === 'admin' && (
            <button
              type="button"
              onClick={() => {
                markAuditSeen();
                setActiveTab('audit');
              }}
              className="relative h-9 w-9 rounded-lg bg-[#0c061a] border border-purple-500/30 text-purple-200 hover:bg-purple-950/70 flex items-center justify-center"
              title="Alertas de Auditoría"
            >
              <Icon name="notifications_active" size={16}/>
              {adminAuditAlerts.length > 0 && (
                <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-red-600 text-white text-[8px] font-black flex items-center justify-center ring-2 ring-[#040108]">
                  {adminAuditAlerts.length}
                </span>
              )}
            </button>
          )}
          {/* Active User Role Badge */}
          <div className="w-auto flex items-center justify-center gap-1 px-2 h-9 rounded-lg bg-[#0c061a] border border-purple-500/30 text-[8.5px] font-black uppercase text-purple-200">
            <span className={`w-2 h-2 rounded-full ${
              currentUser.role === 'admin' ? 'bg-purple-400' :
              currentUser.role === 'cajero' ? 'bg-cyan-400' :
              currentUser.role === 'delivery' ? 'bg-amber-400' : 'bg-indigo-400'
            } animate-pulse`}></span>
            <span className="hidden xl:inline">{
              currentUser.role === 'admin' ? 'Dueño' :
              currentUser.role === 'cajero' ? 'Cajera' :
              currentUser.role === 'delivery' ? 'Delivery' : 'Mozo'
            }</span>
          </div>

          <div className="flex items-center gap-1.5">
            <div 
              className={`w-2.5 h-2.5 rounded-full transition-colors ${register.isOpen ? 'bg-emerald-400 shadow-sm shadow-emerald-400/50 animate-pulse' : 'bg-amber-500'}`} 
              title={register.isOpen ? 'Caja Abierta' : 'Caja Cerrada'} 
            />
            <span className="text-[8px] font-black uppercase tracking-wider text-slate-300 hidden xl:inline">
              {register.isOpen ? 'Caja Abierta' : 'Caja Cerrada'}
            </span>
          </div>

          {isAuthenticated && (
            <button
              type="button"
              onClick={() => {
                if (window.confirm("¿Desea cerrar la sesión de NEXT CRM?")) {
                  setIsAuthenticated(false);
                  localStorage.removeItem('nextcrm_auth');
                  showMessage("Sesión cerrada");
                }
              }}
              className="h-8 px-1.5 hover:bg-red-950/50 text-slate-400 hover:text-red-300 rounded-lg transition-all border border-transparent hover:border-red-500/30 flex items-center gap-1 text-[8.5px] font-black uppercase cursor-pointer"
              title="Cerrar sesión NEXT CRM"
            >
              <Icon name="logout" size={15} />
              <span className="hidden xl:inline">Salir</span>
            </button>
          )}
        </div>
        </div>
      </header>

      {showStockAlertModal && lowStockAlerts.length > 0 && (
        <div className="fixed inset-0 z-[9998] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-3xl max-h-[82vh] bg-[#0b0518] border-2 border-red-500/50 rounded-[28px] shadow-2xl shadow-red-950/40 overflow-hidden flex flex-col">
            <div className="px-5 py-4 bg-red-950/60 border-b border-red-500/30 flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-xl bg-red-500/15 border border-red-500/30 text-red-300 flex items-center justify-center">
                  <Icon name="inventory_2" size={23}/>
                </div>
                <div>
                  <div className="text-[10px] font-black uppercase tracking-[0.18em] text-red-300">Advertencia de inventario</div>
                  <h2 className="text-xl font-black uppercase text-white">Stock bajo</h2>
                  <p className="text-[10px] font-bold text-slate-400 mt-0.5">
                    {lowStockAlerts.length} {lowStockAlerts.length === 1 ? 'artículo llegó' : 'artículos llegaron'} a 10 o menos. El aviso se repite cada 10 minutos hasta corregirlo.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => snoozeStockAlert(true)}
                  className="h-9 px-3 rounded-xl border border-amber-500/30 bg-amber-950/40 text-amber-200 hover:bg-amber-900/60 text-[9px] font-black uppercase"
                >
                  Minimizar
                </button>
                <button
                  type="button"
                  onClick={() => snoozeStockAlert(false)}
                  className="w-9 h-9 rounded-xl border border-red-500/30 bg-red-950/40 text-red-200 hover:bg-red-900/60 flex items-center justify-center"
                  title="Cerrar por 10 minutos"
                >
                  ✕
                </button>
              </div>
            </div>

            <div className="p-4 overflow-y-auto custom-dark-scrollbar space-y-2">
              {lowStockAlerts.map(item => (
                <div key={item.firestoreId} className="p-3 rounded-xl bg-[#06020e] border border-red-500/20 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-black text-sm uppercase text-white truncate">{item.name}</div>
                    <div className="text-[9px] font-bold uppercase text-slate-500 mt-0.5">
                      {item.category || 'Stock'} • aviso a 10 {getItemUnitSymbol(item)}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="font-mono text-2xl font-black text-red-300">{item.currentQty}</div>
                    <div className="text-[9px] font-black uppercase text-slate-500">{getItemUnit(item)}</div>
                  </div>
                </div>
              ))}
            </div>

            <div className="p-4 border-t border-red-500/20 flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div className="text-[9px] font-bold text-slate-500">
                Si minimizás o cerrás, la advertencia permanece en el header y vuelve a abrirse en 10 minutos si el stock sigue bajo.
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowStockAlertModal(false);
                  setStockAlertMinimized(false);
                  setActiveTab('stock');
                }}
                className="h-10 px-4 rounded-xl bg-red-600 hover:bg-red-500 text-white text-[10px] font-black uppercase flex items-center gap-2"
              >
                <Icon name="inventory_2" size={14}/> Ir a Stock
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Container */}
      <main className="pizzeria-workspace flex-1 min-h-0 overflow-hidden relative bg-[#040108]">
        {/* POS Tab */}
        {activeTab === 'pos' && (
          <PosWizard
            key={posHomeResetKey}
            posStep={posStep}
            setPosStep={setPosStep}
            menu={menu}
            allMenuItems={allMenuItems}
            activeCategory={activeCategory}
            setActiveCategory={setActiveCategory}
            cart={cart}
            setCart={setCart}
            addToCart={addToCart}
            updateQuantity={updateQuantity}
            cartTotal={cartTotal}
            orderType={orderType}
            setOrderType={setOrderType}
            paymentMethod={paymentMethod}
            setPaymentMethod={setPaymentMethod}
            cashProvided={cashProvided}
            setCashProvided={setCashProvided}
            orderTip={orderTip}
            setOrderTip={setOrderTip}
            orderNotes={orderNotes}
            setOrderNotes={setOrderNotes}
            clientInfo={clientInfo}
            setClientInfo={setClientInfo}
            allClients={allClients}
            matchingClients={matchingClients}
            showClientDropdown={showClientDropdown}
            setShowClientDropdown={setShowClientDropdown}
            isScheduled={isScheduled}
            setIsScheduled={setIsScheduled}
            scheduledTime={scheduledTime}
            setScheduledTime={setScheduledTime}
            editingOrder={editingOrder}
            clearForm={clearForm}
            handleCheckout={handleCheckout}
            isSubmitting={isSubmitting}
            setToppingModal={setToppingModal}
            showMessage={showMessage}
            onReprintTicket={handleReprintOrderTicket}
            menuShortages={menuShortages}
            th={th}
            db={db}
            appId={appId}
          />
        )}

        {/* KDS Monitor Tab */}
        {activeTab === 'kitchen' && (
          <KdsMonitor
            orders={orders}
            db={db}
            appId={appId}
            WARNING_THRESHOLDS={WARNING_THRESHOLDS}
            setNotesModal={setNotesModal}
            handleEditOrder={handleEditOrder}
            notifyClientWhatsApp={notifyClientWhatsApp}
            setDeliveryShareModal={setDeliveryShareModal}
            setEditOrderModal={setEditOrderModal}
            handleDirectDispatch={handleDirectDispatch}
            requestDeleteOrder={requestDeleteOrder}
            showMessage={showMessage}
            onReprintTicket={handleReprintOrderTicket}
          />
        )}

        {/* PEDIDOS PRONTOS: salida automática desde KDS según destino */}
        {activeTab === 'ready' && (() => {
          const readyOrders = orders
            .filter(o => !o.isArchived && o.status === 'Listo')
            .filter(o => {
              const t = String(o.type || '').trim().toLowerCase();
              return ['local', 'mostrador', 'retiro', 'mesa', 'salon', 'salón', 'mesas', 'envío', 'envio', 'delivery'].includes(t);
            });

          const readyLocalOrders = readyOrders.filter(o =>
            ['local', 'mostrador', 'retiro'].includes(String(o.type || '').trim().toLowerCase())
          );
          const readyTableOrders = readyOrders.filter(o =>
            ['mesa', 'salon', 'salón', 'mesas'].includes(String(o.type || '').trim().toLowerCase())
          );
          const readyDeliveryOrders = readyOrders.filter(o =>
            ['envío', 'envio', 'delivery'].includes(String(o.type || '').trim().toLowerCase())
          );

          const readySections = [
            {
              id: 'local',
              label: 'Retiro Local',
              icon: 'storefront',
              orders: readyLocalOrders,
              empty: 'No hay pedidos para retirar'
            },
            {
              id: 'mesa',
              label: 'Mesas',
              icon: 'table_restaurant',
              orders: readyTableOrders,
              empty: 'No hay pedidos para mesas'
            },
            {
              id: 'delivery',
              label: 'Delivery',
              icon: 'two_wheeler',
              orders: readyDeliveryOrders,
              empty: 'No hay pedidos para delivery'
            }
          ];

          return (
            <div className="mobile-page-scroll h-full overflow-y-auto lg:overflow-hidden bg-[#040108] p-2 sm:p-4">
              <div className="w-full h-auto lg:h-full max-w-[1800px] mx-auto flex flex-col gap-3 min-h-0 pb-2 lg:pb-0">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 sm:gap-4 shrink-0">
                  <div>
                    <div className="text-[9px] font-black uppercase tracking-[0.2em] text-purple-400">Salida de Cocina</div>
                    <h1 className="text-xl sm:text-2xl font-black uppercase text-white">Pedidos Prontos</h1>
                    <p className="text-[9px] font-bold uppercase text-slate-500 mt-0.5">
                      KDS → Retiro local, mesas o delivery según destino.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {readySections.map(section => (
                      <div key={section.id} className="h-11 min-w-[105px] px-3 rounded-xl bg-[#0c0519] border border-purple-500/25 flex items-center justify-center gap-2">
                        <Icon name={section.icon} size={15} className="text-purple-300"/>
                        <div className="leading-none">
                          <div className="text-sm font-black font-mono text-white">{section.orders.length}</div>
                          <div className="text-[7px] font-black uppercase text-slate-500 mt-1">{section.label}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 flex-none lg:flex-1 min-h-0">
                  {readySections.map(section => (
                    <section key={section.id} className="min-h-[220px] lg:min-h-0 rounded-[20px] sm:rounded-[24px] border border-purple-500/20 bg-[#080312] flex flex-col overflow-hidden">
                      <div className="h-12 px-3 flex items-center justify-between border-b border-purple-500/20 bg-[#0d061a] shrink-0">
                        <div className="flex items-center gap-2">
                          <div className="w-8 h-8 rounded-xl bg-purple-600/20 border border-purple-500/30 flex items-center justify-center text-purple-300">
                            <Icon name={section.icon} size={17}/>
                          </div>
                          <div>
                            <div className="text-[11px] font-black uppercase text-white">{section.label}</div>
                            <div className="text-[8px] font-bold uppercase text-slate-500">{section.orders.length} listos</div>
                          </div>
                        </div>
                      </div>

                      <div className="flex-1 min-h-0 overflow-y-auto custom-dark-scrollbar p-2.5 space-y-2.5">
                        {section.orders.length === 0 ? (
                          <div className="h-full min-h-[180px] flex flex-col items-center justify-center text-center text-slate-600">
                            <Icon name={section.icon} size={32} className="opacity-30"/>
                            <div className="mt-2 text-[9px] font-black uppercase">{section.empty}</div>
                          </div>
                        ) : (
                          section.orders.map(o => (
                            <OrderCard
                              key={o.firestoreId}
                              order={o}
                              db={db}
                              appId={appId}
                              WARNING_THRESHOLDS={WARNING_THRESHOLDS}
                              setNotesModal={setNotesModal}
                              handleEditOrder={handleEditOrder}
                              notifyClientWhatsApp={notifyClientWhatsApp}
                              setDeliveryShareModal={setDeliveryShareModal}
                              setEditOrderModal={setEditOrderModal}
                              handleDirectDispatch={handleDirectDispatch}
                              requestDeleteOrder={requestDeleteOrder}
                              finalizeOrder={finalizeOrder}
                              onReprintTicket={handleReprintOrderTicket}
                              showMessage={showMessage}
                            />
                          ))
                        )}
                      </div>
                    </section>
                  ))}
                </div>
              </div>
            </div>
          );
        })()}

        {/* GESTIÓN: pantalla por módulos con botones grandes */}
        {activeTab === 'management' && (
          <div className="h-full min-h-0 overflow-y-auto md:overflow-hidden overscroll-contain touch-pan-y no-scrollbar bg-[#040108] p-3 sm:p-5">
            <div className="w-full max-w-[1200px] min-h-full md:h-full mx-auto flex flex-col justify-start md:justify-center pb-6 md:pb-0">
              <div className="text-center mb-3">
                <div className="text-[10px] font-black uppercase tracking-[0.22em] text-purple-400">Administración</div>
                <h1 className="text-2xl sm:text-3xl font-black uppercase text-white">Gestión</h1>
                <p className="text-[10px] sm:text-xs font-bold uppercase text-slate-500 mt-1">Elegí el módulo que querés abrir.</p>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 2xl:grid-cols-6 gap-2.5 sm:gap-3">
                {[
                  {id:'cash', label:'Caja', icon:'account_balance_wallet', roles:['admin','cajero'], note:'Dinero y medios de pago'},
                  {id:'reports', label:'Métricas', icon:'bar_chart', roles:['admin'], note:'Ventas y rendimiento'},
                  {id:'history', label:'Historial', icon:'history', roles:['admin'], note:'Turnos cerrados'},
                  {id:'finished', label:'Finalizados', icon:'check_circle', roles:['admin','cajero'], note:'Ventas cobradas'},
                  {id:'clients', label:'Clientes', icon:'people', roles:['admin'], note:'Directorio de clientes'},
                  {id:'stock', label:'Stock', icon:'inventory_2', roles:['admin','cajero'], note:'Inventario y alertas'},
                  {id:'products', label:'Menú', icon:'menu_book', roles:['admin'], note:'Productos y precios'},
                  {id:'web', label:'Pedidos Web', icon:'public', roles:['admin','cajero'], note:'Pedidos online'},
                  {id:'staff', label:'Propinas', icon:'payments', roles:['admin','cajero','mozo','delivery'], note:'Personal y propinas'},
                  {id:'manual', label:'Manual', icon:'auto_stories', roles:['admin','cajero','mozo','delivery'], note:'Ayuda operativa'},
                  {id:'support', label:'Soporte', icon:'support_agent', roles:['admin'], note:'Incidentes y ayuda'},
                  {id:'audit', label:'Auditoría', icon:'fact_check', roles:['admin'], note:'Cambios y borrados de pedidos'}
                ].filter(item => item.roles.includes(currentUser.role)).map(item => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveTab(item.id)}
                    className="group min-h-[118px] sm:min-h-0 sm:aspect-[1.18/1] rounded-[22px] border border-purple-500/25 bg-gradient-to-br from-[#16092b] via-[#0e061b] to-[#080311] hover:border-purple-300/70 hover:from-[#231044] hover:to-[#0d051b] transition-all shadow-lg hover:shadow-purple-950/50 cursor-pointer p-2.5 flex flex-col items-center justify-center text-center relative overflow-hidden"
                  >
                    <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-purple-600 via-fuchsia-500 to-indigo-600 opacity-80"/>
                    <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-[18px] bg-purple-600/20 border border-purple-400/30 text-purple-200 flex items-center justify-center mb-2.5 group-hover:scale-105 transition-all">
                      <Icon name={item.icon} size={26}/>
                    </div>
                    <div className="text-[13px] sm:text-sm font-black uppercase text-white leading-tight">{item.label}</div>
                    <div className="mt-1.5 text-[9px] font-bold uppercase text-slate-500">{item.note}</div>
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Dedicated Delivery Fleet & GPS Routing Tab */}
        {activeTab === 'delivery' && (
          <div className="h-full overflow-y-auto no-scrollbar bg-[#040108]">
            <DeliveryRiderTab
              orders={orders as any}
              db={db}
              appId={appId}
              currentUser={currentUser}
              showMessage={showMessage}
            />
          </div>
        )}

        {/* Generic active orders tab (counter, tables, web) */}
        {(['counter', 'tables', 'web'].includes(activeTab)) && (
          <div className="p-8 h-full overflow-y-auto no-scrollbar bg-[#040108]">
             <div className="max-w-[1600px] mx-auto grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6 content-start">
               {orders.filter(o => !o.isArchived && o.status !== 'Finalizado' && o.status !== 'Cancelado').filter(o => { 
                   const safeType = String(o.type || '').trim().toLowerCase();
                   if (activeTab === 'counter') return ['local', 'mostrador'].includes(safeType); 
                   if (activeTab === 'tables') return safeType === 'mesa'; 
                   if (activeTab === 'web') return ['web', 'pedido web'].includes(safeType); 
                   return false; 
               }).map(o => (
                  <OrderCard 
                    key={o.firestoreId} 
                    order={o} 
                    db={db} appId={appId} WARNING_THRESHOLDS={WARNING_THRESHOLDS} setNotesModal={setNotesModal} handleEditOrder={handleEditOrder} notifyClientWhatsApp={notifyClientWhatsApp} setDeliveryShareModal={setDeliveryShareModal} setEditOrderModal={setEditOrderModal} handleDirectDispatch={handleDirectDispatch} requestDeleteOrder={requestDeleteOrder} showMessage={showMessage} 
                  />
               ))}
             </div>
          </div>
        )}

        {/* Dedicated Staff & Tips Liquidation Tab */}
        {activeTab === 'staff' && (
          <div className="h-full overflow-y-auto no-scrollbar bg-[#040108]">
            <StaffPerformanceTab
              orders={orders}
              currentUser={currentUser}
              showMessage={showMessage}
            />
          </div>
        )}

        {/* Dedicated Finished Orders & Sales History Tab */}
        {activeTab === 'finished' && (() => {
          const finishedOrders = orders.filter(o => !o.isArchived && o.status === 'Finalizado');
          const filteredOrders = finishedOrders.filter(o => {
            const matchesSearch = !finishedFilter.search || 
              o.id.toLowerCase().includes(finishedFilter.search.toLowerCase()) ||
              (o.client?.name || '').toLowerCase().includes(finishedFilter.search.toLowerCase()) ||
              (o.client?.phone || '').includes(finishedFilter.search) ||
              (o.client?.address || '').toLowerCase().includes(finishedFilter.search.toLowerCase()) ||
              o.items.some(it => it.name.toLowerCase().includes(finishedFilter.search.toLowerCase()));

            const matchesMethod = finishedFilter.method === 'TODOS' || (o.paymentMethod || 'Efectivo') === finishedFilter.method;
            const matchesType = finishedFilter.type === 'TODOS' || (o.type || '').toLowerCase().includes(finishedFilter.type.toLowerCase());
            return matchesSearch && matchesMethod && matchesType;
          });

          const totalFilteredSales = filteredOrders.reduce((sum, o) => sum + (o.total || 0), 0);
          const totalFilteredTips = filteredOrders.reduce((sum, o) => sum + (o.tip || 0), 0);
          const totalFilteredCash = filteredOrders.filter(o => o.paymentMethod === 'Efectivo').reduce((sum, o) => sum + (o.total || 0), 0);

          return (
            <div className="p-3.5 sm:p-5 md:p-6 lg:px-7 lg:py-6 h-full overflow-y-auto bg-[#040108] text-slate-100 no-scrollbar space-y-6">
              <div className="w-full max-w-none mx-auto space-y-8">
                {/* Header & Export Actions */}
                <div className="w-full flex items-center gap-5 border-b border-purple-500/20 pb-4">
                  <div className="shrink-0 min-w-[320px]">
                    <h1 className="text-4xl font-black uppercase tracking-tighter text-white flex items-center gap-3">
                      <Icon name="history" size={36} className="text-purple-400"/> Historial de Ventas
                    </h1>
                    <p className="text-slate-400 font-bold uppercase text-[10px] tracking-widest mt-1">
                      {['admin', 'cajero'].includes(currentUser.role)
                        ? 'Comandas cobradas del turno actual • Permite editar, borrar y exportar'
                        : 'Comandas cobradas del turno actual • Permite ver y exportar'}
                    </p>
                  </div>
                  <div className="flex-1 min-w-0 flex items-center justify-end gap-1.5 flex-nowrap overflow-x-auto no-scrollbar whitespace-nowrap">
                    {currentUser.role === 'admin' && finishedOrders.length > 0 && (
                      <button 
                        onClick={handleClearAllFinishedOrders}
                        className="h-9 px-3 bg-red-950/50 hover:bg-red-900/70 border border-red-500/40 text-red-200 rounded-xl font-black uppercase text-[9px] transition-all flex items-center shrink-0 gap-2 shadow-xs cursor-pointer"
                        title="Eliminar todas las comandas finalizadas"
                      >
                        <Icon name="delete_sweep" size={10}/> 🗑️ Vaciar Finalizados
                      </button>
                    )}
                    <button 
                      onClick={() => setImportExcelModalOpen(true)} 
                      className="h-9 px-3 bg-[#130826] border border-purple-500/40 text-purple-200 hover:text-white rounded-xl font-black uppercase text-[9px] transition-all flex items-center shrink-0 gap-2 shadow-xs cursor-pointer"
                      title="Importar ventas o turnos desde archivo Excel"
                    >
                      <Icon name="upload_file" size={10} className="text-purple-300"/> 📥 Importar Excel
                    </button>
                    <button 
                      onClick={() => exportOrdersToCSV(filteredOrders)} 
                      className="h-9 px-3 bg-[#160829] border border-purple-500/30 text-purple-300 hover:bg-[#220c40] rounded-xl font-black uppercase text-[9px] transition-all flex items-center shrink-0 gap-2 shadow-xs"
                      title="Descargar listado en formato Excel / CSV"
                    >
                      <Icon name="download" size={10}/> Excel (CSV)
                    </button>
                    <button 
                      onClick={() => exportOrdersToPDF(filteredOrders)} 
                      className="h-9 px-3 bg-purple-600 text-slate-950 hover:bg-purple-400 rounded-xl font-black uppercase text-[9px] transition-all flex items-center shrink-0 gap-2 shadow-md shadow-purple-500/20"
                      title="Descargar o imprimir reporte en PDF"
                    >
                      <Icon name="print" size={10}/> PDF
                    </button>
                  </div>
                </div>

                {/* Multiselect Toolbar */}
                {currentUser.role === 'admin' && filteredOrders.length > 0 && (
                  <div className="bg-[#0b0518] p-4 rounded-2xl border border-purple-500/20 flex flex-wrap items-center justify-between gap-3">
                    <label className="flex items-center gap-2.5 text-xs font-black uppercase text-purple-200 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={filteredOrders.length > 0 && filteredOrders.every(o => selectedFinishedOrders.includes(o.firestoreId))}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedFinishedOrders(filteredOrders.map(o => o.firestoreId));
                          } else {
                            setSelectedFinishedOrders([]);
                          }
                        }}
                        className="w-4 h-4 accent-purple-600 rounded cursor-pointer"
                      />
                      <span>Seleccionar Todos ({filteredOrders.length})</span>
                    </label>

                    {selectedFinishedOrders.length > 0 && (
                      <div className="flex items-center gap-3">
                        <span className="text-xs font-black text-slate-400 uppercase">
                          {selectedFinishedOrders.length} seleccionados
                        </span>
                        <button
                          onClick={handleDeleteSelectedFinishedOrders}
                          className="px-4 py-2 bg-red-600 hover:bg-red-500 text-white rounded-xl font-black text-xs uppercase flex items-center gap-1.5 transition-all shadow-md shadow-red-600/30 cursor-pointer"
                        >
                          <Icon name="delete" size={10}/> Eliminar Seleccionados ({selectedFinishedOrders.length})
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Filters & Search */}
                <div className="bg-[#0b0518] p-6 rounded-[30px] border border-purple-500/20 shadow-sm grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="relative">
                    <Icon name="search" size={10} className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400"/>
                    <input 
                      type="text" 
                      placeholder="Buscar por ID, cliente, teléfono, item..." 
                      value={finishedFilter.search} 
                      onChange={e => setFinishedFilter({ ...finishedFilter, search: e.target.value })} 
                      className="w-full pl-11 pr-4 py-3 bg-[#06020e] border border-purple-500/30 text-purple-100 placeholder-slate-500 rounded-2xl text-xs font-black uppercase outline-none focus:border-purple-400"
                    />
                  </div>
                  <div>
                    <select 
                      value={finishedFilter.method} 
                      onChange={e => setFinishedFilter({ ...finishedFilter, method: e.target.value })} 
                      className="w-full py-3 px-4 bg-[#06020e] border border-purple-500/30 text-purple-100 rounded-2xl text-xs font-black uppercase outline-none focus:border-purple-400"
                    >
                      <option value="TODOS">Todos los medios de pago</option>
                      <option value="Efectivo">Efectivo</option>
                      <option value="Débito">Débito</option>
                      <option value="Crédito">Crédito</option>
                      <option value="Transferencia">Transferencia</option>
                      <option value="Mercado Pago">Mercado Pago</option>
                      <option value="A confirmar">A confirmar</option>
                    </select>
                  </div>
                  <div>
                    <select 
                      value={finishedFilter.type} 
                      onChange={e => setFinishedFilter({ ...finishedFilter, type: e.target.value })} 
                      className="w-full py-3 px-4 bg-[#06020e] border border-purple-500/30 text-purple-100 rounded-2xl text-xs font-black uppercase outline-none focus:border-purple-400"
                    >
                      <option value="TODOS">Todos los tipos de pedido</option>
                      <option value="local">Mostrador / Local</option>
                      <option value="mesa">Mesas</option>
                      <option value="envío">Delivery / Envío</option>
                      <option value="web">Pedidos Web</option>
                    </select>
                  </div>
                </div>

                {/* KPI Cards */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className="bg-[#0b0518] p-6 rounded-[28px] border border-purple-500/20 shadow-xs">
                    <div className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Total Ventas Filtradas</div>
                    <div className="text-3xl font-black text-white mt-1">${totalFilteredSales}</div>
                  </div>
                  <div className="bg-[#0b0518] p-6 rounded-[28px] border border-purple-500/20 shadow-xs">
                    <div className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Comandas Cobradas</div>
                    <div className="text-3xl font-black text-white mt-1">{filteredOrders.length}</div>
                  </div>
                  <div className="bg-[#0b0518] p-6 rounded-[28px] border border-purple-500/20 shadow-xs">
                    <div className="text-[10px] font-black text-purple-400 uppercase tracking-widest">Efectivo Cobrado</div>
                    <div className="text-3xl font-black text-purple-400 mt-1">${totalFilteredCash}</div>
                  </div>
                  <div className="bg-[#0b0518] p-6 rounded-[28px] border border-purple-500/20 shadow-xs">
                    <div className="text-[10px] font-black text-purple-300 uppercase tracking-widest">Total Propinas</div>
                    <div className="text-3xl font-black text-purple-300 mt-1">${totalFilteredTips}</div>
                  </div>
                </div>

                {/* Sales Cards Grid */}
                {filteredOrders.length === 0 ? (
                  <div className="bg-[#0b0518] p-12 rounded-[40px] border border-purple-500/20 text-center space-y-3">
                    <Icon name="search_off" size={48} className="mx-auto text-slate-500"/>
                    <div className="font-black text-slate-300 text-lg uppercase">No se encontraron ventas finalizadas</div>
                    <div className="text-xs font-bold text-slate-500">Pruebe ajustando los filtros de búsqueda o el medio de pago.</div>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                    {filteredOrders.map(order => {
                      const isSelected = selectedFinishedOrders.includes(order.firestoreId);
                      return (
                      <div key={order.firestoreId} className={`bg-[#0b0518] rounded-[32px] p-6 border shadow-sm flex flex-col justify-between transition-all ${
                        isSelected ? 'border-purple-500 bg-[#120726]' : 'border-purple-500/20 hover:border-purple-500/40'
                      }`}>
                        <div className="space-y-4">
                          {/* Order Header with Selection Checkbox */}
                          <div className="flex justify-between items-start border-b border-purple-500/10 pb-3">
                            <div className="flex items-start gap-2.5">
                              <input
                                type="checkbox"
                                checked={isSelected}
                                onChange={(e) => {
                                  if (e.target.checked) {
                                    setSelectedFinishedOrders(prev => [...prev, order.firestoreId]);
                                  } else {
                                    setSelectedFinishedOrders(prev => prev.filter(id => id !== order.firestoreId));
                                  }
                                }}
                                className="mt-1 w-4 h-4 accent-purple-600 rounded cursor-pointer shrink-0"
                              />
                              <div>
                                <div className="flex items-center gap-2">
                                  <span className="font-black text-sm bg-purple-600 text-slate-950 px-2.5 py-1 rounded-xl shadow-xs font-mono">{order.id}</span>
                                  <span className="font-black text-xs text-slate-400 uppercase">{new Date(order.createdAt).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})}</span>
                                </div>
                                <div className="font-black text-sm uppercase text-white mt-2">{order.client?.name || 'CLIENTE GENERAL'}</div>
                                {order.client?.phone && <div className="text-[11px] font-bold text-purple-400">{order.client.phone}</div>}
                                {order.client?.address && <div className="text-[10px] font-bold text-slate-400 uppercase mt-0.5">{order.client.address} {order.client.zone ? `(${order.client.zone})` : ''}</div>}
                              </div>
                            </div>
                            <div className="flex flex-col items-end gap-1">
                              <span className="text-[10px] font-black uppercase px-2.5 py-1 rounded-lg bg-purple-950 text-purple-300 border border-purple-500/30">
                                {order.type || 'Local'}
                              </span>
                              <span className="text-[10px] font-black uppercase px-2.5 py-1 rounded-lg bg-[#06020e] text-slate-300 border border-purple-500/20">
                                {order.paymentMethod || 'Efectivo'}
                              </span>
                            </div>
                          </div>

                          {/* Items */}
                          <ul className="text-xs space-y-1.5 py-1">
                            {order.items.map((it, idx) => (
                              <li key={idx} className="flex justify-between items-start">
                                <div>
                                  <span className="font-black text-slate-200">{it.quantity || 1}x {it.name}</span>
                                  {it.selectedToppings && it.selectedToppings.length > 0 && (
                                    <div className="text-[10px] text-purple-400 font-bold italic mt-0.5">
                                      + {it.selectedToppings.map(t => t.name).join(', ')}
                                    </div>
                                  )}
                                </div>
                                <span className="font-black text-purple-300">${Math.round((it.finalPrice || 0) * (it.quantity || 1))}</span>
                              </li>
                            ))}
                          </ul>

                          {/* Notes */}
                          {order.notes && (
                            <div className="p-3 bg-purple-950/40 border border-purple-500/30 rounded-2xl text-[11px] font-bold text-purple-200">
                              📝 <span className="uppercase">{order.notes}</span>
                            </div>
                          )}
                        </div>

                        {/* Bottom Total & Actions */}
                        <div className="mt-6 pt-4 border-t border-purple-500/10 space-y-4">
                          <div className="flex justify-between items-end">
                            <div>
                              <div className="text-[9px] font-black text-slate-400 uppercase tracking-wider">Total Cobrado</div>
                              <div className="text-3xl font-black text-purple-400 leading-none">${order.total}</div>
                              {order.tip ? <div className="text-[10px] font-black text-purple-300 mt-1">+ ${order.tip} Propina</div> : null}
                            </div>
                            <button 
                              onClick={() => handleReprintOrderTicket(order)} 
                              className="p-3 bg-[#160829] hover:bg-[#220c40] text-purple-300 border border-purple-500/30 rounded-2xl text-xs font-black uppercase transition-all flex items-center gap-1.5 shadow-xs"
                              title="Reimprimir ticket de la comanda"
                            >
                              <Icon name="print" size={16}/> Ticket
                            </button>
                          </div>

                          {/* Action Buttons: finalizados son editables solo por Admin; Caja puede eliminarlos */}
                          <div className="flex gap-2 pt-2 border-t border-purple-500/10">
                            {['admin', 'cajero'].includes(currentUser.role) && (
                              <button 
                                onClick={() => handleOpenEditSale(order)} 
                                className="flex-1 py-2.5 bg-blue-950/60 hover:bg-blue-900/80 border border-blue-500/30 text-blue-300 rounded-xl text-xs font-black uppercase transition-all flex items-center justify-center gap-1"
                              >
                                <Icon name="edit" size={10}/> Editar Venta
                              </button>
                            )}
                            <button 
                              onClick={() => handleDeleteSale(order.firestoreId, order.id)} 
                              className={`${currentUser.role === 'admin' ? 'px-4' : 'flex-1 px-4'} py-2.5 bg-red-950/60 hover:bg-red-900/80 border border-red-500/30 text-red-300 rounded-xl text-xs font-black uppercase transition-all flex items-center justify-center gap-1`}
                              title="Eliminar comanda del registro"
                            >
                              <Icon name="delete" size={10}/> {currentUser.role === 'cajero' ? 'Eliminar' : ''}
                            </button>
                          </div>
                        </div>
                      </div>
                    ); })}
                  </div>
                )}
              </div>
            </div>
          );
        })()}

        {/* Clients / CRM Tab */}
        {activeTab === 'clients' && (
          <CrmClientsTab
            allClients={allClients}
            clients={clients}
            clientSearch={clientSearch}
            setClientSearch={setClientSearch}
            setNewClientModal={setNewClientModal}
            handleRestoreClientsFromHistory={handleRestoreClientsFromHistory}
            handleDeleteClient={handleDeleteClient}
            setClientInfo={setClientInfo}
            setOrderType={setOrderType}
            setActiveTab={setActiveTab}
            setPosStep={setPosStep}
            showMessage={showMessage}
            setEditingClient={setEditingClient}
            db={db}
            appId={appId}
          />
        )}

        {/* Products / Menu Tab */}
        {activeTab === 'products' && (
          <div className="p-3.5 sm:p-5 md:p-6 lg:p-6 h-full overflow-y-auto bg-[#040108] text-slate-100 no-scrollbar space-y-5 sm:space-y-6">
            <div className="w-full max-w-none mx-auto space-y-6">
              <div className="w-full grid grid-cols-[290px_minmax(0,1fr)] items-center gap-2 border-b border-purple-500/20 pb-3">
                <div className="min-w-0">
                  <h1 className="text-[22px] xl:text-[25px] font-black uppercase tracking-tighter text-white flex items-center gap-2 whitespace-nowrap">
                    <Icon name="menu_book" size={24} className="text-purple-400"/> Configuración del Menú
                  </h1>
                  <p className="text-slate-400 font-bold uppercase text-[7px] xl:text-[8px] tracking-[0.12em] mt-0.5 whitespace-nowrap">Precios, gustos y categorías • editar y borrar sin duplicados</p>
                </div>
                <div className="min-w-0 flex items-center gap-1 w-full">
                  <button 
                    onClick={() => setIsImportMenuModalOpen(true)}
                    className="h-7 px-1 bg-[#160829] border border-purple-500/40 text-purple-200 hover:bg-[#251046] hover:text-white rounded-lg font-black uppercase text-[6.5px] xl:text-[7px] transition-all flex-1 min-w-0 flex items-center justify-center gap-0.5 shadow-xs whitespace-nowrap"
                    title="Importar menú desde Excel (.xlsx, .csv) o formato texto"
                  >
                    <Icon name="upload_file" size={10} className="text-purple-300"/> Importar
                  </button>
                  {Object.keys(menu).some(cat => (menu[cat] || []).length > 0) && (
                    <button 
                      onClick={handleClearAllMenu}
                      className="h-7 px-1 bg-red-950/40 hover:bg-red-900/60 border border-red-500/30 text-red-300 rounded-lg font-black uppercase text-[6.5px] xl:text-[7px] transition-all flex-1 min-w-0 flex items-center justify-center gap-0.5 shadow-xs whitespace-nowrap"
                      title="Vaciar todo el menú para comenzar de cero"
                    >
                      <Icon name="delete" size={10}/> Vaciar
                    </button>
                  )}
                  <button 
                    onClick={handleRestoreDefaultMenu}
                    className="h-7 px-1 bg-purple-600/20 hover:bg-purple-600/40 border border-purple-500/50 text-purple-200 rounded-lg font-black uppercase text-[6.5px] xl:text-[7px] transition-all flex-1 min-w-0 flex items-center justify-center gap-0.5 shadow-xs whitespace-nowrap"
                    title="Cargar y sincronizar la carta oficial del folleto de EL ÁRBOL"
                  >
                    <Icon name="refresh" size={10}/> Carta
                  </button>
                  <button 
                    onClick={handleCleanDuplicates}
                    className="h-7 px-1 bg-purple-950/60 hover:bg-purple-900/80 border border-purple-500/40 text-purple-200 rounded-lg font-black uppercase text-[6.5px] xl:text-[7px] transition-all flex-1 min-w-0 flex items-center justify-center gap-0.5 shadow-xs whitespace-nowrap"
                    title="Buscar y eliminar automáticamente productos duplicados del menú"
                  >
                    <Icon name="cleaning_services" size={10}/> Duplicados
                  </button>
                  <button 
                    onClick={() => exportMenuToCSV(menu)} 
                    className="h-7 px-1 bg-[#160829] border border-purple-500/30 text-purple-300 hover:bg-[#220c40] rounded-lg font-black uppercase text-[6.5px] xl:text-[7px] transition-all flex-1 min-w-0 flex items-center justify-center gap-0.5 shadow-xs whitespace-nowrap"
                    title="Exportar menú a Excel (CSV)"
                  >
                    <Icon name="download" size={10}/> Excel
                  </button>
                  <button 
                    onClick={() => exportMenuToPDF(menu)} 
                    className="h-8 px-1.5 bg-[#160829] border border-purple-500/30 text-purple-300 hover:bg-[#220c40] rounded-xl font-black uppercase text-[7px] xl:text-[7.5px] transition-all flex items-center justify-center gap-0.5 shadow-xs min-w-0 whitespace-nowrap"
                    title="Descargar menú en PDF"
                  >
                    <Icon name="print" size={10}/> PDF
                  </button>
                  <button onClick={() => setNewProductModal(true)} className="h-7 px-1 bg-purple-600 text-slate-950 rounded-lg font-black uppercase text-[6.5px] xl:text-[7px] hover:bg-purple-400 transition-all flex-1 min-w-0 flex items-center justify-center gap-0.5 shadow-md shadow-purple-500/20 whitespace-nowrap">
                    <Icon name="add" size={10}/> Nuevo
                  </button>
                </div>
              </div>

              {Object.keys(menu).length === 0 || Object.values(menu).every((arr: any) => !arr || arr.length === 0) ? (
                <div className="bg-[#0b0518] p-12 rounded-[40px] border border-purple-500/20 text-center space-y-4 max-w-xl mx-auto">
                  <Icon name="menu_book" size={56} className="mx-auto text-purple-400 opacity-60" />
                  <h3 className="text-xl font-black uppercase text-white">Menú Limpio / Vacío</h3>
                  <p className="text-xs font-bold text-slate-400 uppercase leading-relaxed">
                    No hay productos cargados en el menú. Puedes crear nuevos productos manualmente, cargar tus productos desde Excel con "Importar Menú" o restaurar el menú base sugerido.
                  </p>
                  <div className="flex flex-wrap justify-center gap-3 pt-3">
                    <button 
                      onClick={() => setIsImportMenuModalOpen(true)} 
                      className="px-5 py-3 bg-purple-600 hover:bg-purple-500 text-white rounded-2xl font-black uppercase text-xs transition-all flex items-center gap-2 shadow-lg shadow-purple-600/30 cursor-pointer"
                    >
                      <Icon name="upload_file" size={16} /> 📥 Importar Menú Excel
                    </button>
                    <button 
                      onClick={() => setNewProductModal(true)} 
                      className="px-5 py-3 bg-[#160829] hover:bg-[#251046] text-purple-300 border border-purple-500/30 rounded-2xl font-black uppercase text-xs transition-all flex items-center gap-2"
                    >
                      <Icon name="add" size={16} /> + Nuevo Producto
                    </button>
                    <button 
                      onClick={handleRestoreDefaultMenu} 
                      className="px-4 py-3 bg-slate-900 hover:bg-slate-800 text-slate-400 hover:text-white border border-slate-700/50 rounded-2xl font-black uppercase text-[11px] transition-all flex items-center gap-2"
                    >
                      <Icon name="refresh" size={10} /> Restaurar Menú Sugerido
                    </button>
                  </div>
                </div>
              ) : null}

              {/* Category Filter Pills (Sub-Header) */}
              <div className="bg-[#0b0518] p-3 rounded-2xl border border-purple-500/20 flex items-center gap-2 overflow-x-auto no-scrollbar scroll-smooth">
                {[
                  { id: 'TODAS', label: 'Todas las Categorías', icon: 'apps' },
                  { id: 'promos', label: 'Promos', icon: 'stars' },
                  { id: 'pizzas', label: 'Pizzas', icon: 'local_pizza' },
                  { id: 'fainas', label: 'Fainás', icon: 'bakery_dining' },
                  { id: 'figazas', label: 'Figazzas', icon: 'breakfast_dining' },
                  { id: 'pizzetas', label: 'Pizzetas', icon: 'local_pizza' },
                  { id: 'sandwiches', label: 'Sándwichs', icon: 'lunch_dining' },
                  { id: 'bebidas', label: 'Bebidas', icon: 'local_bar' },
                  { id: 'postres', label: 'Postres', icon: 'icecream' },
                  { id: 'gustos', label: 'Gustos & Toppings', icon: 'tune' },
                  { id: 'extras', label: 'Extras', icon: 'add_circle' },
                ].map(cat => {
                  const isSelected = menuActiveCategory.toLowerCase() === cat.id.toLowerCase();
                  const count = cat.id === 'TODAS' 
                    ? Object.values(menu).reduce((acc, arr) => acc + (arr?.length || 0), 0)
                    : (menu[cat.id]?.length || 0);

                  return (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => setMenuActiveCategory(cat.id)}
                      className={`px-4 py-2.5 rounded-xl font-black text-xs uppercase transition-all shrink-0 flex items-center gap-2 border cursor-pointer ${
                        isSelected
                          ? 'bg-purple-600 text-slate-950 border-purple-400 shadow-md shadow-purple-500/25'
                          : 'bg-[#06020e] text-slate-300 border-purple-500/20 hover:border-purple-500/50 hover:text-white'
                      }`}
                    >
                      <Icon name={cat.icon} size={15} />
                      <span>{cat.label}</span>
                      <span className={`text-[10px] px-1.5 py-0.5 rounded-md font-mono font-black ${
                        isSelected ? 'bg-slate-950 text-purple-300' : 'bg-purple-950/80 text-purple-400 border border-purple-500/30'
                      }`}>
                        {count}
                      </span>
                    </button>
                  );
                })}
              </div>

              {Object.keys(menu)
                .filter(catKey => menuActiveCategory === 'TODAS' || catKey.toLowerCase() === menuActiveCategory.toLowerCase())
                .map(catKey => {
                const itemsInCat = menu[catKey] || [];
                if (itemsInCat.length === 0) return null;
                return (
                <div key={catKey} className="bg-[#0b0518] p-8 rounded-[40px] border border-purple-500/20 shadow-sm space-y-4">
                  <h2 className="text-2xl font-black uppercase text-white border-b border-purple-500/20 pb-3 flex items-center justify-between">
                    <span className="flex items-center gap-2">
                      <Icon name="category" size={24} className="text-purple-400"/> {catKey}
                    </span>
                    <span className="text-[10px] font-black uppercase text-purple-400 bg-purple-950/80 border border-purple-500/30 px-3 py-1 rounded-full">
                      {(menu[catKey] || []).length} artículos
                    </span>
                  </h2>
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {(menu[catKey] || []).map(item => (
                      <div key={item.id} className="bg-[#06020e] p-5 rounded-[25px] border border-purple-500/20 flex flex-col justify-between hover:border-purple-500/40 transition-all">
                        <div>
                          <div className="flex justify-between items-start mb-1">
                            <div className="font-black text-sm uppercase text-white">{item.name}</div>
                            <div className="flex items-center gap-1">
                              {item.isMeter ? (
                                <span className="text-[9px] font-black uppercase px-2 py-0.5 bg-blue-950 text-blue-300 border border-blue-500/30 rounded-md">Metro</span>
                              ) : item.isPortion ? (
                                <span className="text-[9px] font-black uppercase px-2 py-0.5 bg-purple-950 text-purple-300 border border-purple-500/30 rounded-md">Porción</span>
                              ) : null}
                              {item.hasToppings && (
                                <span className="text-[9px] font-black uppercase px-2 py-0.5 bg-purple-950 text-purple-200 border border-purple-500/30 rounded-md">Gustos</span>
                              )}
                            </div>
                          </div>
                          {item.desc && <div className="text-[10px] font-bold text-slate-400 uppercase italic mt-1">{item.desc}</div>}
                        </div>
                        <div className="mt-4 pt-3 border-t border-purple-500/15 space-y-3">
                          <div className="flex justify-between items-end">
                            <span className="text-2xl font-black text-purple-400">${item.price}</span>
                            <div className="text-[10px] font-bold text-slate-400 uppercase">
                              {item.isMeter ? 'Por metro' : (item.isPortion ? 'Porción' : 'Unidad')}
                            </div>
                          </div>
                          <div className="flex gap-2 pt-1 border-t border-purple-500/10">
                            <button 
                              onClick={() => handleOpenEditProduct(catKey, item)} 
                              className="flex-1 py-2 bg-[#160829] border border-purple-500/30 hover:bg-[#1a3325] text-purple-300 rounded-xl font-black text-[11px] uppercase transition-all flex items-center justify-center gap-0.5 shadow-xs"
                            >
                              <Icon name="edit" size={13}/> Editar
                            </button>
                            <button 
                              onClick={() => handleDeleteProduct(catKey, item.id)} 
                              className="px-3 py-2 bg-red-950/60 hover:bg-red-900/80 border border-red-500/30 text-red-300 rounded-xl font-black text-[11px] uppercase transition-all flex items-center justify-center"
                              title="Borrar / Eliminar producto"
                            >
                              <Icon name="delete" size={10}/>
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Stock Tab (Control de Inventario en Tiempo Real) */}
        {activeTab === 'stock' && (
          <div className="p-3.5 sm:p-5 md:p-6 lg:px-7 lg:py-6 h-full overflow-y-auto bg-[#040108] text-slate-100 no-scrollbar space-y-6">
            <div className="w-full max-w-none mx-auto space-y-8">
              {/* Header Banner */}
              <div className="w-full flex items-center gap-5 border-b border-purple-500/20 pb-4">
                <div className="shrink-0 min-w-[320px]">
                  <div className="flex items-center gap-3">
                    <h1 className="text-4xl font-black uppercase tracking-tighter text-white flex items-center gap-3">
                      <Icon name="inventory_2" size={36} className="text-purple-400"/> Control de Stock
                    </h1>
                    <span className="text-[10px] font-black uppercase px-3 py-1 bg-purple-950 text-purple-300 border border-purple-500/30 rounded-full">
                      {stockItems.length} Artículos
                    </span>
                  </div>
                  <p className="text-slate-400 font-bold uppercase text-[10px] tracking-widest mt-1">
                    Inventario en vivo • Deducción automática por comandas • Ajuste manual libre y no bloqueante
                  </p>
                </div>

                <div className="flex-1 min-w-0 flex items-center justify-end gap-1.5 flex-nowrap overflow-x-auto no-scrollbar whitespace-nowrap">
                  <button 
                    onClick={() => setIsImportStockModalOpen(true)} 
                    className="h-9 px-3 bg-[#160829] border border-purple-500/40 text-purple-200 hover:bg-[#251046] hover:text-white rounded-xl font-black uppercase text-[9px] transition-all flex items-center shrink-0 gap-2 shadow-xs cursor-pointer"
                    title="Importar catálogo de stock desde Excel (.xlsx, .csv) o texto"
                  >
                    <Icon name="upload_file" size={10} className="text-purple-300"/> 📥 Importar Stock
                  </button>
                  <button
                    onClick={() => setShortageModalOpen(true)}
                    className="h-9 px-3 bg-amber-950/50 hover:bg-amber-900/60 border border-amber-500/35 text-amber-200 rounded-xl font-black uppercase text-[9px] transition-all flex items-center shrink-0 gap-1.5 shadow-xs cursor-pointer"
                    title="Marcar ingredientes o productos faltantes"
                  >
                    <Icon name="warning" size={10}/> Faltantes
                    {menuShortages.filter(r => r.active).length > 0 && (
                      <span className="min-w-5 h-5 px-1 rounded-full bg-amber-400 text-black flex items-center justify-center text-[9px]">
                        {menuShortages.filter(r => r.active).length}
                      </span>
                    )}
                  </button>
                  {stockItems.length > 0 && (
                    <button 
                      onClick={handleClearAllStock} 
                      className="h-9 px-3 bg-red-950/40 hover:bg-red-900/60 border border-red-500/30 text-red-300 rounded-xl font-black uppercase text-[9px] transition-all flex items-center shrink-0 gap-1.5 shadow-xs"
                      title="Eliminar todos los artículos del stock para arrancar de cero"
                    >
                      <Icon name="delete" size={10}/> Vaciar Stock
                    </button>
                  )}
                  <button 
                    onClick={() => setNewStockItemModal(true)} 
                    className="h-9 px-3 bg-purple-600 text-slate-950 hover:bg-purple-400 rounded-xl font-black uppercase text-[9px] transition-all flex items-center shrink-0 gap-2 shadow-md shadow-purple-500/20"
                  >
                    <Icon name="add" size={10}/> + Nuevo Artículo
                  </button>
                  {!register.isOpen && (
                    <button 
                      onClick={() => setActiveTab('cash')} 
                      className="h-9 px-3 bg-[#160829] text-purple-300 border border-purple-500/30 hover:bg-[#220c40] rounded-xl font-black uppercase text-[9px] transition-all flex items-center shrink-0 gap-2"
                    >
                      <Icon name="account_balance_wallet" size={10}/> Abrir Caja
                    </button>
                  )}
                </div>
              </div>

              {lowStockAlerts.length > 0 && (
                <div className="bg-red-950/35 border border-red-500/45 rounded-[24px] p-4 space-y-3 shadow-lg shadow-red-950/20">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-red-500/15 border border-red-500/30 text-red-300 flex items-center justify-center">
                        <Icon name="warning" size={20}/>
                      </div>
                      <div>
                        <div className="text-xs font-black uppercase text-red-200">Stock bajo</div>
                        <div className="text-[10px] font-bold text-slate-400">
                          Aviso automático al llegar a 10 o menos. Tocá un artículo para corregirlo.
                        </div>
                      </div>
                    </div>
                    <span className="px-3 py-1 rounded-full bg-red-500 text-white text-[10px] font-black uppercase">
                      {lowStockAlerts.length} {lowStockAlerts.length === 1 ? 'alerta' : 'alertas'}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2">
                    {lowStockAlerts.map(item => (
                      <button
                        key={item.firestoreId}
                        type="button"
                        onClick={() => setEditStockModal({
                          isOpen: true,
                          item,
                          form: {
                            name: item.name || '',
                            category: item.category || '',
                            qty: Number(register.currentStock?.[item.firestoreId] ?? 0)
                          }
                        })}
                        className="text-left p-3 rounded-xl bg-[#090313] border border-red-500/25 hover:border-red-400/60 transition-colors"
                      >
                        <div className="font-black text-[10px] uppercase text-white truncate">{item.name}</div>
                        <div className="mt-1 flex items-end justify-between gap-2">
                          <span className="text-[9px] font-bold uppercase text-slate-500">{getItemUnit(item)}</span>
                          <span className="font-mono font-black text-lg text-red-300">
                            {item.currentQty} {getItemUnitSymbol(item)}
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {stockItems.length === 0 ? (
                <div className="bg-[#0b0518] p-12 rounded-[40px] border border-purple-500/20 text-center space-y-4 max-w-xl mx-auto">
                  <Icon name="inventory_2" size={56} className="mx-auto text-purple-400 opacity-60" />
                  <h3 className="text-xl font-black uppercase text-white">Inventario Limpio / Vacío</h3>
                  <p className="text-xs font-bold text-slate-400 uppercase leading-relaxed">
                    No hay artículos en el inventario. El sistema está limpio y listo para arrancar de cero. Puedes importar tus insumos y productos desde Excel o crearlos manualmente.
                  </p>
                  <div className="flex flex-wrap justify-center gap-3 pt-3">
                    <button 
                      onClick={() => setIsImportStockModalOpen(true)} 
                      className="h-9 px-3 bg-purple-600 hover:bg-purple-500 text-white rounded-2xl font-black uppercase text-[9px] transition-all flex items-center shrink-0 gap-2 shadow-lg shadow-purple-600/30 cursor-pointer"
                    >
                      <Icon name="upload_file" size={10} /> 📥 Importar Stock Excel
                    </button>
                    <button 
                      onClick={() => setNewStockItemModal(true)} 
                      className="h-9 px-3 bg-[#160829] hover:bg-[#251046] text-purple-300 border border-purple-500/30 rounded-2xl font-black uppercase text-[9px] transition-all flex items-center shrink-0 gap-2"
                    >
                      <Icon name="add" size={10} /> + Nuevo Artículo
                    </button>
                  </div>
                </div>
              ) : null}

              {/* Status & Non-blocking notice */}
              {!register.isOpen ? (
                <div className="bg-purple-950/40 border border-purple-500/40 p-5 rounded-[28px] flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <div className="p-3 bg-purple-500/20 text-purple-300 rounded-2xl">
                      <Icon name="info" size={24}/>
                    </div>
                    <div>
                      <div className="text-xs font-black uppercase text-purple-200">Caja cerrada actualmente</div>
                      <div className="text-[11px] font-bold text-slate-300">
                        Puedes ajustar los valores de stock libremente. Al abrir la caja, podrás confirmar este stock o abrir en $0 sin restricción.
                      </div>
                    </div>
                  </div>
                  <button
                    onClick={() => setActiveTab('cash')}
                    className="px-4 py-2 bg-purple-600 hover:bg-purple-300 text-slate-950 rounded-xl font-black text-[11px] uppercase shrink-0"
                  >
                    Ir al Arqueo
                  </button>
                </div>
              ) : (
                <div className="bg-[#0b0518] border border-purple-500/30 p-5 rounded-[28px] flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <div className="p-3 bg-purple-500/20 text-purple-400 rounded-2xl">
                      <Icon name="sync" size={24} className="animate-spin" />
                    </div>
                    <div>
                      <div className="text-xs font-black uppercase text-purple-300">Turno en curso y sincronizado</div>
                      <div className="text-[11px] font-bold text-slate-300">
                        Cada venta registrada descuenta automáticamente del inventario. Puedes modificar cualquier valor con los controles rápidos.
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Grouped Stock Items */}
              <div className="space-y-6">
                {Object.entries<StockItem[]>(
                  stockItems.reduce((acc: Record<string, StockItem[]>, item: StockItem) => {
                    const cat = item.category || 'Otros';
                    if (!acc[cat]) acc[cat] = [];
                    acc[cat].push(item);
                    return acc;
                  }, {})
                ).map(([catName, itemsInCat]) => (
                  <div key={catName} className="bg-[#0b0518] p-6 rounded-[35px] border border-purple-500/20 shadow-md space-y-4">
                    <div className="border-b border-purple-500/20 pb-3 flex items-center justify-between">
                      <span className="text-sm font-black uppercase tracking-wider text-purple-300 flex items-center gap-2">
                        <span className="w-3 h-3 rounded-full bg-purple-400"></span>
                        {catName}
                      </span>
                      <span className="text-[10px] font-black uppercase text-purple-400 bg-purple-950/80 border border-purple-500/30 px-3 py-1 rounded-full">
                        {itemsInCat.length} {itemsInCat.length === 1 ? 'artículo' : 'artículos'}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
                      {itemsInCat.map(item => {
                        const unit = getItemUnit(item);
                        const symbol = getItemUnitSymbol(item);
                        const step = unit === 'Metros' ? 0.5 : 1;
                        const fastStep = unit === 'Metros' ? 1 : 5;
                        
                        // If register open, use live current stock, else initialStockInput
                        const liveStockVal = register.isOpen && register.currentStock 
                          ? register.currentStock[item.firestoreId] 
                          : undefined;
                        const inputValStr = initialStockInput[item.firestoreId] ?? '';
                        const currentDisplayVal = liveStockVal !== undefined ? liveStockVal : (parseFloat(inputValStr) || 0);

                        const isLow = currentDisplayVal <= 3 && currentDisplayVal > 0;
                        const isZero = currentDisplayVal === 0;

                        const handleAdjustStock = async (delta: number) => {
                          const nextVal = Math.max(0, Math.round((currentDisplayVal + delta) * 100) / 100);
                          if (register.isOpen) {
                            try {
                              const updated = { ...(register.currentStock || {}), [item.firestoreId]: nextVal };
                              await updateDoc(doc(db, 'artifacts', appId, 'public', 'data', 'config', 'register'), {
                                currentStock: updated
                              });
                            } catch (e: any) {
                              showMessage("Error: " + e.message, "error");
                            }
                          } else {
                            setInitialStockInput(prev => ({ ...prev, [item.firestoreId]: nextVal.toString() }));
                          }
                        };

                        const handleDirectChange = async (val: string) => {
                          const num = parseFloat(val) || 0;
                          if (register.isOpen) {
                            try {
                              const updated = { ...(register.currentStock || {}), [item.firestoreId]: num };
                              await updateDoc(doc(db, 'artifacts', appId, 'public', 'data', 'config', 'register'), {
                                currentStock: updated
                              });
                            } catch (e: any) {
                              showMessage("Error: " + e.message, "error");
                            }
                          } else {
                            setInitialStockInput(prev => ({ ...prev, [item.firestoreId]: val }));
                          }
                        };

                        return (
                          <div 
                            key={item.firestoreId} 
                            className={`p-4 rounded-[26px] border transition-all flex flex-col justify-between gap-3 shadow-md ${
                              isZero 
                                ? 'bg-red-950/30 border-red-500/40' 
                                : isLow 
                                ? 'bg-purple-950/30 border-purple-500/40' 
                                : 'bg-[#0b0518] border-purple-500/20 hover:border-purple-500/40'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-1">
                              <div className="min-w-0 flex-1">
                                <div className="text-[12px] font-black uppercase text-slate-100 truncate" title={item.name}>{item.name}</div>
                                <div className="text-[9px] font-bold text-slate-400 uppercase mt-0.5">{unit} ({symbol})</div>
                              </div>
                              <button 
                                type="button" 
                                onClick={() => handleDeleteStockItem(item.firestoreId)}
                                className="text-slate-500 hover:text-red-400 p-1 transition-colors"
                                title="Eliminar artículo de stock"
                              >
                                <Icon name="delete" size={16}/>
                              </button>
                            </div>

                            <div className="flex items-center justify-between gap-2">
                              <div className="text-2xl font-black text-purple-400 tracking-tight">
                                {currentDisplayVal} <span className="text-xs text-slate-400 font-bold">{symbol}</span>
                              </div>
                              <span className={`text-[9px] font-black uppercase px-2 py-0.5 rounded-full ${
                                isZero 
                                  ? 'bg-red-950 text-red-400 border border-red-500/40' 
                                  : isLow 
                                  ? 'bg-purple-950 text-purple-300 border border-purple-500/40' 
                                  : 'bg-purple-950 text-purple-400 border border-purple-500/40'
                              }`}>
                                {isZero ? 'Agotado' : isLow ? 'Bajo' : 'OK'}
                              </span>
                            </div>

                            <div className="flex items-center gap-1 shrink-0 bg-[#06020e] p-1.5 rounded-xl border border-purple-500/20">
                              <button 
                                type="button"
                                onClick={() => handleAdjustStock(-step)}
                                className="w-8 h-8 bg-[#160829] hover:bg-[#220c40] text-purple-300 rounded-lg font-black text-xs flex items-center justify-center transition-all"
                                title={`Restar ${step}`}
                              >
                                -
                              </button>

                              <div className="relative flex-1">
                                <input 
                                  type="number" 
                                  step={unit === 'Metros' ? "0.5" : "1"}
                                  min="0"
                                  placeholder="0"
                                  value={register.isOpen && liveStockVal !== undefined ? liveStockVal : (initialStockInput[item.firestoreId] ?? currentDisplayVal)} 
                                  onChange={e => handleDirectChange(e.target.value)}
                                  className="w-full py-1 pr-4 pl-1 bg-transparent text-center font-black text-xs text-purple-100 outline-none"
                                />
                                <span className="absolute right-1 top-1/2 -translate-y-1/2 text-[9px] font-bold text-slate-500 pointer-events-none">
                                  {symbol}
                                </span>
                              </div>

                              <button 
                                type="button"
                                onClick={() => handleAdjustStock(step)}
                                className="w-8 h-8 bg-purple-600 hover:bg-purple-400 text-slate-950 rounded-lg font-black text-xs flex items-center justify-center transition-all shadow-xs"
                                title={`Sumar ${step}`}
                              >
                                +
                              </button>

                              <button 
                                type="button"
                                onClick={() => handleAdjustStock(fastStep)}
                                className="px-2 h-8 bg-[#160829] hover:bg-[#220c40] text-purple-300 rounded-lg font-black text-[10px] flex items-center justify-center transition-all border border-purple-500/30"
                                title={`Sumar rápido +${fastStep}`}
                              >
                                +{fastStep}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Reportes Tab */}
        {activeTab === 'reports' && (
          <div className="p-3.5 sm:p-5 md:p-6 lg:px-7 lg:py-6 h-full overflow-y-auto bg-[#040108] text-slate-100 no-scrollbar space-y-6">
            <div className="w-full max-w-none mx-auto space-y-8">
              <div className="w-full flex items-center gap-5 border-b border-purple-500/20 pb-4">
                <div className="shrink-0 min-w-[320px]">
                  <h1 className="text-4xl font-black uppercase tracking-tighter text-white">Reporte del Turno</h1>
                  <p className="text-slate-400 font-bold uppercase text-[10px] tracking-widest mt-1">Estadísticas detalladas de ventas actuales</p>
                </div>
                <div className="flex-1 min-w-0 flex items-center justify-end gap-1.5 flex-nowrap overflow-x-auto no-scrollbar whitespace-nowrap">
                  <button 
                    onClick={() => setImportExcelModalOpen(true)}
                    className="h-9 px-3 bg-[#160829] border border-purple-500/40 text-purple-200 hover:bg-[#251046] hover:text-white rounded-xl font-black uppercase text-[9px] transition-all flex items-center shrink-0 gap-2 shadow-xs cursor-pointer"
                    title="Importar ventas y reportes históricos desde archivo Excel (.xlsx, .csv)"
                  >
                    <Icon name="upload_file" size={10} className="text-purple-300"/> 📥 Importar Reportes Excel
                  </button>
                  {orders.length > 0 && (
                    <button 
                      onClick={handleClearAllOrders}
                      className="h-9 px-3 bg-red-950/40 hover:bg-red-900/60 border border-red-500/30 text-red-300 rounded-xl font-black uppercase text-[9px] transition-all flex items-center shrink-0 gap-1.5 shadow-xs"
                      title="Vaciar comandas activas y finalizadas del reporte"
                    >
                      <Icon name="delete" size={10}/> Limpiar Ventas
                    </button>
                  )}
                  <button 
                    onClick={() => handlePrintClosureReport(undefined, 'full')} 
                    className="h-9 px-3 bg-purple-600 text-slate-950 hover:bg-purple-400 rounded-xl font-black uppercase text-[9px] transition-all flex items-center shrink-0 gap-2 shadow-md shadow-purple-500/20"
                  >
                    <Icon name="print" size={10}/> 📄 Imprimir Contabilidad (A4)
                  </button>
                  <button 
                    onClick={() => handlePrintClosureReport(undefined, 'thermal')} 
                    className="h-9 px-3 bg-[#0b0518] text-purple-300 border border-purple-500/30 rounded-xl font-black uppercase text-[10px] hover:bg-[#160829] transition-all flex items-center gap-2"
                  >
                    <Icon name="receipt" size={10}/> 🖨️ Ticket Resumen
                  </button>
                  <button 
                    onClick={() => {
                      const finished = orders.filter(o => !o.isArchived && o.status === 'Finalizado');
                      exportOrdersToCSV(finished);
                    }} 
                    className="h-9 px-3 bg-[#160829] text-purple-300 border border-purple-500/20 rounded-xl font-black uppercase text-[10px] hover:bg-[#220c40] flex items-center gap-2"
                  >
                    <Icon name="download" size={10}/> 📊 Exportar Ventas CSV
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
                 <div className="bg-[#0b0518] p-8 rounded-[35px] shadow-sm border border-purple-500/20">
                    <div className="text-[10px] text-slate-400 font-black uppercase tracking-widest mb-1">Ventas Totales</div>
                    <div className="text-4xl font-black text-white">${reportData.totalSales}</div>
                 </div>
                 <div className="bg-[#0b0518] p-8 rounded-[35px] shadow-sm border border-purple-500/20">
                    <div className="text-[10px] text-slate-400 font-black uppercase tracking-widest mb-1">Comandas Cobradas</div>
                    <div className="text-4xl font-black text-purple-400">{reportData.finishedTotal}</div>
                 </div>
                 <div className="bg-[#0b0518] p-8 rounded-[35px] shadow-sm border border-purple-500/30">
                    <div className="text-[10px] text-purple-300 font-black uppercase tracking-widest mb-1">Propinas</div>
                    <div className="text-4xl font-black text-purple-300">${reportData.totalTips}</div>
                 </div>
                 <div className="bg-purple-950/80 p-8 rounded-[35px] shadow-xl text-white border border-purple-500/40">
                    <div className="text-[10px] text-purple-300 font-black uppercase tracking-widest mb-1">Efectivo en Caja</div>
                    <div className="text-4xl font-black text-purple-400">${register.currentCash}</div>
                 </div>
              </div>

              {/* Physical Quantities & Meters Sold */}
              <div>
                 <h2 className="text-2xl font-black uppercase tracking-tighter text-slate-200 mb-4 flex items-center gap-2">
                    <Icon name="calculate" size={24} className="text-purple-400"/> Cantidades Físicas (Incluye Promos)
                 </h2>
                 <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
                    <div className="bg-[#0b0518] p-6 rounded-[24px] border border-blue-500/30 flex flex-col items-center text-center">
                       <span className="text-[10px] text-blue-400 font-black uppercase tracking-widest mb-1">Metros de Pizza</span>
                       <span className="text-4xl font-black text-blue-300">{reportData.physicalTotals.metrosPizza} m</span>
                    </div>
                    <div className="bg-[#0b0518] p-6 rounded-[24px] border border-purple-500/30 flex flex-col items-center text-center">
                       <span className="text-[10px] text-purple-300 font-black uppercase tracking-widest mb-1">Fainás Totales</span>
                       <span className="text-4xl font-black text-purple-200">{reportData.physicalTotals.fainas}</span>
                    </div>
                    <div className="bg-[#0b0518] p-6 rounded-[24px] border border-purple-500/30 flex flex-col items-center text-center">
                       <span className="text-[10px] text-purple-400 font-black uppercase tracking-widest mb-1">Pizzetas Totales</span>
                       <span className="text-4xl font-black text-purple-300">{reportData.physicalTotals.pizzetas}</span>
                    </div>
                    <div className="bg-[#0b0518] p-6 rounded-[24px] border border-purple-500/30 flex flex-col items-center text-center">
                       <span className="text-[10px] text-purple-400 font-black uppercase tracking-widest mb-1">Porciones Pizza</span>
                       <span className="text-4xl font-black text-purple-300">{reportData.physicalTotals.porcionesPizza}</span>
                    </div>
                    <div className="bg-[#0b0518] p-6 rounded-[24px] border border-rose-500/30 flex flex-col items-center text-center">
                       <span className="text-[10px] text-rose-400 font-black uppercase tracking-widest mb-1">Sándwiches</span>
                       <span className="text-4xl font-black text-rose-300">{reportData.physicalTotals.sandwiches}</span>
                    </div>
                 </div>
              </div>
            </div>
          </div>
        )}

        {/* Arqueo de Caja Tab */}
        {activeTab === 'cash' && (
          <div className="p-4 md:p-8 h-full overflow-y-auto bg-[#040108] text-slate-100 no-scrollbar">
            {!register.isOpen ? (
              <div className="w-full max-w-none mx-auto space-y-6 pb-12">
                {/* Header Banner */}
                <div className="w-full bg-[#0b0518] p-4 rounded-2xl shadow-sm border border-purple-500/20 flex items-center gap-5">
                  <div className="flex items-center gap-4">
                    <div className="p-4 bg-purple-600 text-slate-950 rounded-[24px] shadow-md shrink-0 font-black">
                      <Icon name="account_balance_wallet" size={32}/>
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <h2 className="text-2xl md:text-3xl font-black uppercase tracking-tighter text-white">
                          Apertura de Caja & Control de Stock
                        </h2>
                        <span className="text-[10px] font-black uppercase px-2.5 py-1 bg-purple-950 text-purple-300 rounded-full border border-purple-500/40">
                          Stock Opcional
                        </span>
                      </div>
                      <p className="text-xs font-bold text-slate-400 uppercase mt-1">
                        Ingrese el efectivo inicial y ajuste el inventario disponible. El stock es editable pero no es obligatorio para iniciar el turno.
                      </p>
                    </div>
                  </div>

                  <div className="flex-1 min-w-0 flex items-center justify-end gap-1.5 flex-nowrap overflow-x-auto no-scrollbar whitespace-nowrap">
                    <button 
                      type="button"
                      onClick={() => setNewStockItemModal(true)}
                      className="h-9 px-3 bg-purple-600 text-slate-950 hover:bg-purple-400 rounded-2xl font-black text-xs uppercase flex items-center gap-2 transition-all shadow-md shadow-purple-500/20"
                    >
                      <Icon name="add" size={10}/> + Nuevo Artículo
                    </button>
                    <button 
                      type="button"
                      onClick={() => {
                        const preset: Record<string, string> = {};
                        stockItems.forEach(item => {
                          const unit = getItemUnit(item);
                          if (unit === 'Metros') {
                            preset[item.firestoreId] = item.name.toLowerCase().includes('figaza') ? '10' : '15';
                          } else if (unit === 'Porciones') {
                            preset[item.firestoreId] = '30';
                          } else {
                            preset[item.firestoreId] = '20';
                          }
                        });
                        setInitialStockInput(preset);
                        showMessage("Preset sugerido de stock cargado");
                      }}
                      className="h-9 px-3 bg-[#160829] text-purple-300 hover:bg-[#220c40] rounded-2xl font-black text-xs uppercase flex items-center gap-2 border border-purple-500/30 transition-all"
                    >
                      <Icon name="auto_awesome" size={10}/> Preset Sugerido
                    </button>
                    <button 
                      type="button"
                      onClick={() => {
                        setInitialStockInput({});
                        showMessage("Conteo de stock puesto en 0");
                      }}
                      className="h-9 px-3 bg-[#160829] text-slate-400 hover:bg-[#220c40] rounded-2xl font-black text-xs uppercase flex items-center gap-2 border border-slate-700/50 transition-all"
                    >
                      <Icon name="restart_alt" size={10}/> Poner en 0
                    </button>
                  </div>
                </div>

                {/* Top Section: Cash Input & Primary Action */}
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                  {/* Cash Card */}
                  <div className="lg:col-span-2 bg-[#0b0518] p-6 md:p-8 rounded-[35px] shadow-sm border border-purple-500/30 flex flex-col justify-between space-y-4">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-black text-slate-200 uppercase tracking-widest flex items-center gap-2">
                        <Icon name="payments" size={20} className="text-purple-400"/> Efectivo Inicial en Caja ($)
                      </label>
                      <span className="text-[10px] font-black uppercase text-purple-300 bg-purple-950 px-3 py-1 rounded-full border border-purple-500/40">
                        Efectivo al abrir
                      </span>
                    </div>

                    <div className="space-y-3">
                      <div className="relative w-full">
                        <span className="absolute left-5 top-1/2 -translate-y-1/2 text-2xl font-black text-slate-500">$</span>
                        <input 
                          type="number" 
                          className="w-full text-3xl md:text-4xl pl-12 pr-6 py-4 bg-[#040108] rounded-[22px] font-black text-white outline-none border-2 border-purple-500/30 focus:border-purple-400 transition-all" 
                          value={initialCashInput} 
                          onChange={e=>setInitialCashInput(e.target.value)} 
                          placeholder="0"
                        />
                      </div>
                      <div className="flex items-center gap-2 shrink-0 w-full overflow-x-auto no-scrollbar">
                        {['0', '1000', '2000', '5000', '10000'].map(amount => (
                          <button
                            key={amount}
                            type="button"
                            onClick={() => setInitialCashInput(amount)}
                            className="flex-1 min-w-[65px] h-9 px-3 bg-[#160829] hover:bg-[#220c40] text-purple-300 font-black text-xs rounded-2xl border border-purple-500/30 transition-all text-center"
                          >
                            ${amount}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Turn Start Primary CTA Card */}
                  <div className="bg-[#0b0518] p-6 md:p-8 rounded-[35px] shadow-xl text-white flex flex-col justify-between space-y-4 border border-purple-500/40">
                    <div>
                      <div className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-1">Confirmación</div>
                      <h3 className="text-xl font-black uppercase text-white">Listo para Iniciar</h3>
                      <p className="text-xs text-slate-300 mt-1">
                        {Object.keys(initialStockInput).filter(k => (parseFloat(initialStockInput[k]) || 0) > 0).length} de {stockItems.length} productos con stock declarado
                      </p>
                      <div className="text-[11px] text-purple-400 font-bold mt-2 flex items-center gap-1.5">
                        <Icon name="check_circle" size={10}/> Stock editable y opcional
                      </div>
                    </div>

                    <div className="space-y-2 pt-2">
                      <button 
                        onClick={() => handleOpenRegister(false)} 
                        className="w-full py-4.5 bg-purple-600 hover:bg-purple-400 text-slate-950 font-black uppercase text-xs sm:text-sm rounded-[22px] shadow-lg shadow-purple-500/20 transition-all flex items-center justify-center gap-2"
                      >
                        <Icon name="key" size={20}/> Abrir Caja y Guardar Stock
                      </button>
                      <button 
                        onClick={() => handleOpenRegister(true)} 
                        className="w-full py-3 bg-[#160829] hover:bg-[#220c40] text-slate-300 hover:text-white font-black uppercase text-[11px] rounded-[18px] transition-all flex items-center justify-center gap-1.5 border border-purple-500/30"
                        title="Abre la caja inmediatamente sin cargar stock de productos"
                      >
                        <Icon name="bolt" size={10} className="text-purple-300"/> Abrir Rápido (Sin Stock)
                      </button>
                    </div>
                  </div>
                </div>

                {/* Stock Products Grid grouped by Category */}
                <div className="space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between border-b border-purple-500/20 pb-3 gap-2">
                    <h3 className="text-xl font-black uppercase text-white flex items-center gap-2">
                      <Icon name="inventory_2" size={22} className="text-purple-400"/> Pantalla de Stock de Productos
                    </h3>
                    <div className="text-xs font-bold uppercase text-slate-400 flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full bg-purple-400"></span>
                      Pizzas y Figazas (m) • Fainá (porciones) • Bebidas y Otros (u)
                    </div>
                  </div>

                  <div className="space-y-6">
                    {Object.entries<StockItem[]>(
                      stockItems.reduce((acc: Record<string, StockItem[]>, item: StockItem) => {
                        const cat = item.category || 'Otros';
                        if (!acc[cat]) acc[cat] = [];
                        acc[cat].push(item);
                        return acc;
                      }, {})
                    ).map(([catName, itemsInCat]) => (
                      <div key={catName} className="bg-[#0b0518] p-5 md:p-6 rounded-[30px] border border-purple-500/20 shadow-sm space-y-4">
                        <div className="border-b border-purple-500/20 pb-3 flex items-center justify-between">
                          <span className="text-sm font-black uppercase tracking-wider text-purple-300 flex items-center gap-2">
                            <span className="w-3 h-3 rounded-full bg-purple-400"></span>
                            {catName}
                          </span>
                          <span className="text-[10px] font-black uppercase text-purple-400 bg-purple-950 border border-purple-500/30 px-3 py-1 rounded-full">
                            {itemsInCat.length} {itemsInCat.length === 1 ? 'artículo' : 'artículos'}
                          </span>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3.5">
                          {itemsInCat.map(item => {
                            const unit = getItemUnit(item);
                            const symbol = getItemUnitSymbol(item);
                            const step = unit === 'Metros' ? 0.5 : 1;
                            const fastStep = unit === 'Metros' ? 1 : 5;
                            const curValStr = initialStockInput[item.firestoreId] || '';
                            const curNum = parseFloat(curValStr) || 0;

                            const handleAdjust = (delta: number) => {
                              const nextVal = Math.max(0, Math.round((curNum + delta) * 100) / 100);
                              setInitialStockInput(prev => ({ ...prev, [item.firestoreId]: nextVal.toString() }));
                            };

                            return (
                              <div key={item.firestoreId} className="bg-[#06020e] border border-purple-500/20 hover:border-purple-500/40 p-3.5 rounded-[22px] transition-all flex flex-col justify-between gap-2.5 shadow-xs">
                                <div className="flex items-start justify-between gap-1">
                                  <div className="min-w-0 flex-1">
                                    <div className="text-[11px] font-black uppercase text-slate-100 truncate" title={item.name}>{item.name}</div>
                                    <div className="text-[9px] font-bold text-slate-400 uppercase mt-0.5">{unit} ({symbol})</div>
                                  </div>
                                  <button 
                                    type="button" 
                                    onClick={() => handleDeleteStockItem(item.firestoreId)}
                                    className="text-slate-500 hover:text-red-400 p-1 transition-colors"
                                    title="Eliminar artículo de stock"
                                  >
                                    <Icon name="delete" size={10}/>
                                  </button>
                                </div>

                                <div className="flex items-center gap-1 shrink-0 bg-[#06020e] p-1 rounded-xl border border-purple-500/20 shadow-xs">
                                  <button 
                                    type="button"
                                    onClick={() => handleAdjust(-step)}
                                    className="w-7 h-7 bg-[#160829] hover:bg-[#220c40] text-purple-300 rounded-lg font-black text-xs flex items-center justify-center transition-all"
                                    title={`Restar ${step}`}
                                  >
                                    -
                                  </button>

                                  <div className="relative flex-1">
                                    <input 
                                      type="number" 
                                      step={unit === 'Metros' ? "0.5" : "1"}
                                      min="0"
                                      placeholder="0"
                                      value={curValStr} 
                                      onChange={e => setInitialStockInput({ ...initialStockInput, [item.firestoreId]: e.target.value })}
                                      className="w-full py-1 pr-4 pl-1 bg-transparent text-center font-black text-xs text-white outline-none"
                                    />
                                    <span className="absolute right-1 top-1/2 -translate-y-1/2 text-[9px] font-bold text-slate-400 pointer-events-none">
                                      {symbol}
                                    </span>
                                  </div>

                                  <button 
                                    type="button"
                                    onClick={() => handleAdjust(step)}
                                    className="w-7 h-7 bg-purple-600 hover:bg-purple-400 text-slate-950 rounded-lg font-black text-xs flex items-center justify-center transition-all shadow-xs"
                                    title={`Sumar ${step}`}
                                  >
                                    +
                                  </button>

                                  <button 
                                    type="button"
                                    onClick={() => handleAdjust(fastStep)}
                                    className="px-1.5 h-7 bg-[#160829] hover:bg-[#220c40] text-purple-300 rounded-lg font-black text-[10px] flex items-center justify-center transition-all border border-purple-500/30"
                                    title={`Sumar rápido +${fastStep}`}
                                  >
                                    +{fastStep}
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <div className="w-full max-w-none mx-auto space-y-8">
                <div className="w-full flex items-center justify-between gap-5 bg-[#0b0518] p-4 rounded-2xl shadow-sm border border-purple-500/20">
                  <div className="flex items-center gap-3">
                    <div className="p-4 bg-purple-600 text-slate-950 rounded-full font-black"><Icon name="account_balance_wallet" size={28}/></div>
                    <h2 className="text-3xl font-black uppercase tracking-tighter text-white">Caja Actual</h2>
                  </div>
                  <div className="flex items-center gap-2">
                    <button 
                      onClick={() => handlePrintClosureReport(undefined, 'full')} 
                      className="h-9 px-3 bg-purple-600 text-slate-950 hover:bg-purple-400 rounded-xl font-black uppercase text-[9px] transition-all flex items-center shrink-0 gap-2 shadow-md shadow-purple-500/20"
                      title="Imprimir Informe Completo de Contabilidad (A4/PDF)"
                    >
                      <Icon name="print" size={10}/> Contabilidad (A4)
                    </button>
                    <button 
                      onClick={() => handlePrintClosureReport(undefined, 'thermal')} 
                      className="h-9 px-3 bg-[#06020e] text-purple-300 border border-purple-500/30 rounded-xl font-black uppercase text-xs hover:bg-[#160829] transition-all flex items-center gap-2"
                      title="Imprimir Ticket Térmico Resumen (80mm)"
                    >
                      <Icon name="receipt" size={10}/> Ticket Resumen
                    </button>
                  </div>
                </div>



                {/* Dinero del turno por medio de pago */}
                <div className="space-y-3">
                  <div className="flex items-end justify-between gap-3">
                    <div>
                      <div className="text-[10px] font-black uppercase tracking-[0.2em] text-purple-400">Caja del turno</div>
                      <h3 className="text-xl font-black uppercase text-white">Dinero por medio de pago</h3>
                    </div>
                    <div className="text-right">
                      <div className="text-[9px] font-black uppercase text-slate-500">Total cobrado</div>
                      <div className="text-2xl font-black font-mono text-emerald-300">
                        ${Object.values(reportData.methods).reduce((sum: number, value: any) => sum + (Number(value) || 0), 0)}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
                    {[
                      {label:'Efectivo en caja', value: register.currentCash || 0, icon:'payments', accent:'text-emerald-300'},
                      {label:'Ventas efectivo', value: reportData.methods['Efectivo'] || 0, icon:'local_atm', accent:'text-emerald-200'},
                      {label:'Débito', value: reportData.methods['Débito'] || 0, icon:'credit_card', accent:'text-cyan-300', feeRateLabel:'2,25', fee:reportData.paymentFees['Débito'] || 0, net:reportData.paymentNet['Débito'] || 0},
                      {label:'Crédito', value: reportData.methods['Crédito'] || 0, icon:'credit_card', accent:'text-blue-300', feeRateLabel:'5,99', fee:reportData.paymentFees['Crédito'] || 0, net:reportData.paymentNet['Crédito'] || 0},
                      {label:'Transferencia', value: reportData.methods['Transferencia'] || 0, icon:'account_balance', accent:'text-purple-300'},
                      {label:'Otros / confirmar', value: reportData.methods['A confirmar'] || 0, icon:'pending_actions', accent:'text-amber-300'}
                    ].map(item => (
                      <div key={item.label} className="bg-[#0b0518] border border-purple-500/20 rounded-[22px] p-4 min-h-[110px] flex flex-col justify-between">
                        <div className="flex items-center justify-between gap-2">
                          <div className="text-[9px] font-black uppercase text-slate-400 leading-tight">{item.label}</div>
                          <Icon name={item.icon} size={10} className={item.accent}/>
                        </div>
                        <div>
                          <div className={`text-2xl font-black font-mono ${item.accent}`}>${item.value}</div>
                          {item.feeRateLabel ? (
                            <div className="mt-1 space-y-0.5">
                              <div className="text-[8px] font-black uppercase text-rose-300">
                                Comisión {item.feeRateLabel}%: -${Number(item.fee || 0).toFixed(2)}
                              </div>
                              <div className="text-[10px] font-black uppercase text-emerald-300">
                                Neto: ${Number(item.net || 0).toFixed(2)}
                              </div>
                            </div>
                          ) : null}
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="text-[9px] font-bold text-slate-500 uppercase tracking-wide">
                    Comisiones Mercado Pago / Point y Handy: Débito 2,25% • Crédito 5,99%. No incluye retenciones ni impuestos ajenos al procesador.
                  </div>
                </div>

                <div className="space-y-8">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                    <div className="bg-[#0b0518] p-8 rounded-[40px] shadow-xl border-t-[8px] border-purple-600 border-x border-b border-purple-500/20 text-center flex flex-col justify-between">
                      <div>
                        <div className="text-[11px] font-black text-slate-400 uppercase mb-2">Efectivo Físico en Caja</div>
                        <div className="text-5xl font-black text-purple-400">${register.currentCash}</div>
                      </div>
                      <div className="mt-6 pt-4 border-t border-purple-500/20">
                        <button 
                          onClick={() => setAdjustCashModal({ isOpen: true, cashAmount: String(register.currentCash || 0) })}
                          className="px-5 py-2.5 bg-purple-950 hover:bg-purple-900 text-purple-300 border border-purple-500/30 rounded-xl font-black text-xs uppercase transition-all flex items-center justify-center gap-1.5 mx-auto"
                        >
                          <Icon name="edit" size={10}/> Modificar / Ajustar Caja
                        </button>
                      </div>
                    </div>
                    <div className="bg-[#0b0518] p-8 rounded-[40px] shadow-xl border-t-[8px] border-blue-500 border-x border-b border-blue-500/20">
                      <h3 className="font-black uppercase text-center mb-6 text-sm text-slate-200">Resumen Rápido</h3>
                      <div className="space-y-3">
                        <div className="flex justify-between border-b border-purple-500/10 pb-2"><span className="font-black text-xs uppercase text-slate-400">Ventas Totales:</span><span className="font-black text-lg text-white">${reportData.totalSales}</span></div>
                        <div className="flex justify-between border-b border-purple-500/10 pb-2"><span className="font-black text-xs uppercase text-slate-400">Comisiones MP / Handy:</span><span className="font-black text-lg text-rose-300">-${reportData.totalProcessorFees.toFixed(2)}</span></div>
                        <div className="flex justify-between border-b border-purple-500/10 pb-2"><span className="font-black text-xs uppercase text-slate-400">Neto estimado cobros:</span><span className="font-black text-lg text-emerald-300">${reportData.totalNetReceipts.toFixed(2)}</span></div>
                        <div className="flex justify-between border-b border-purple-500/10 pb-2"><span className="font-black text-xs uppercase text-slate-400">Metros de Pizza:</span><span className="font-black text-lg text-blue-400">{reportData.physicalTotals.metrosPizza} m</span></div>
                        <div className="flex justify-between border-b border-purple-500/10 pb-2"><span className="font-black text-xs uppercase text-slate-400">Fainá (porciones):</span><span className="font-black text-lg text-purple-300">{reportData.physicalTotals.fainas} porciones</span></div>
                      </div>
                    </div>
                  </div>
                  <div className="bg-[#0b0518] border border-amber-500/30 rounded-[28px] p-4 space-y-3">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <div className="text-[10px] font-black uppercase tracking-[0.18em] text-amber-300">Control de tickets del turno</div>
                        <h3 className="text-lg font-black uppercase text-white">Cambios y reimpresiones</h3>
                        <p className="text-[9px] font-bold text-slate-500 mt-1">
                          Revisá estas operaciones antes de cerrar la caja.
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="px-2.5 py-1 rounded-full bg-blue-950/60 border border-blue-500/30 text-blue-300 text-[9px] font-black uppercase">
                          {ticketControlEvents.filter(e => e.isEdit).length} cambios
                        </span>
                        <span className="px-2.5 py-1 rounded-full bg-amber-950/60 border border-amber-500/30 text-amber-300 text-[9px] font-black uppercase">
                          {ticketControlEvents.filter(e => e.isReprint).length} reimp.
                        </span>
                      </div>
                    </div>

                    {ticketControlEvents.length === 0 ? (
                      <div className="p-3 rounded-xl bg-[#06020e] border border-purple-500/15 text-[10px] font-bold text-slate-500 uppercase text-center">
                        Sin cambios ni reimpresiones registradas en este turno
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
                        {ticketControlEvents.map((event: any, idx: number) => (
                          <div key={event.firestoreId || `${event.createdAt}-${idx}`} className="p-3 rounded-xl bg-[#06020e] border border-purple-500/20 flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="font-mono font-black text-sm text-white">{event.ticketCode}</span>
                                <span className={`px-2 py-0.5 rounded-full text-[8px] font-black uppercase border ${event.isReprint ? 'bg-amber-950/50 border-amber-500/30 text-amber-300' : 'bg-blue-950/50 border-blue-500/30 text-blue-300'}`}>
                                  {event.isReprint ? 'Reimpreso' : 'Modificado'}
                                </span>
                              </div>
                              <div className="mt-1 text-[9px] font-bold text-slate-500 truncate">
                                {event.actorDisplayName || event.actorUsername || 'Usuario'} • {event.type}
                              </div>
                            </div>
                            <div className="text-right shrink-0">
                              <div className="text-[10px] font-black text-slate-300">
                                {new Date(Number(event.createdAt || Date.now())).toLocaleTimeString('es-UY', { hour: '2-digit', minute: '2-digit' })}
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="max-w-md mx-auto flex flex-col gap-3">
                    <button 
                      onClick={() => handlePrintClosureReport(undefined, 'full')} 
                      className="w-full py-4 bg-purple-600 hover:bg-purple-400 text-slate-950 rounded-[24px] font-black uppercase text-xs shadow-lg shadow-purple-500/20 flex items-center justify-center gap-2 transition-all"
                    >
                      <Icon name="print" size={10}/> 📄 Imprimir Contabilidad Completa (A4)
                    </button>
                    <button 
                      onClick={() => handlePrintClosureReport(undefined, 'thermal')} 
                      className="w-full py-4 bg-[#0b0518] text-purple-300 border border-purple-500/30 rounded-[24px] font-black uppercase text-xs hover:bg-[#160829] shadow-sm flex items-center justify-center gap-2 transition-all"
                    >
                      <Icon name="receipt" size={10}/> 🖨️ Imprimir Ticket Resumen (80mm)
                    </button>
                    <button 
                      onClick={() => handleCloseRegister(false)} 
                      className="w-full py-5 bg-red-600 hover:bg-red-500 text-white rounded-[24px] font-black uppercase text-xs shadow-xl mt-2 transition-all"
                    >
                      🔒 Cerrar Caja y Archivar Turno
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Historial Tab */}
        {activeTab === 'history' && (
          <div className="p-3.5 sm:p-5 md:p-6 lg:px-7 lg:py-6 h-full overflow-y-auto bg-[#040108] text-slate-100 no-scrollbar space-y-6">
             <div className="w-full max-w-none mx-auto space-y-8">
               <div className="w-full flex items-center gap-5 border-b border-purple-500/20 pb-4">
                 <div className="shrink-0 min-w-[390px]">
                   <h1 className="text-4xl font-black uppercase tracking-tighter text-white flex items-center gap-3">
                     <Icon name="archive" size={36} className="text-purple-400"/> Historial de Turnos Cerrados
                   </h1>
                   <p className="text-slate-400 font-bold uppercase text-[10px] tracking-widest mt-1">
                     Registros históricos de sesiones de caja • Permite editar, eliminar y reimprimir informes
                   </p>
                 </div>
                 <div className="flex-1 min-w-0 flex items-center justify-end gap-1.5 flex-nowrap overflow-x-auto no-scrollbar whitespace-nowrap">
                   {sessions.length > 0 && (
                     <button 
                       onClick={handleClearAllHistory} 
                       className="h-9 px-3 bg-red-950/40 hover:bg-red-900/60 border border-red-500/30 text-red-300 rounded-xl font-black uppercase text-[9px] transition-all flex items-center shrink-0 gap-1.5 shadow-xs cursor-pointer"
                       title="Eliminar todos los turnos del historial"
                     >
                       <Icon name="delete_sweep" size={10}/> 🗑️ Vaciar Historial
                     </button>
                   )}
                   <button 
                     onClick={() => setImportExcelModalOpen(true)} 
                     className="h-9 px-3 bg-[#130826] border border-purple-500/40 text-purple-200 hover:text-white rounded-xl font-black uppercase text-[9px] transition-all flex items-center shrink-0 gap-2 shadow-xs cursor-pointer"
                     title="Importar turnos o pedidos desde archivo Excel"
                   >
                     <Icon name="upload_file" size={10} className="text-purple-300"/> 📥 Importar Excel
                   </button>
                   {sessions.length > 0 && (
                     <button 
                       onClick={() => exportSessionsToCSV(sessions)} 
                       className="h-9 px-3 bg-[#0b0518] border border-purple-500/30 text-purple-300 hover:bg-[#160829] rounded-xl font-black uppercase text-[9px] transition-all flex items-center shrink-0 gap-2 shadow-xs"
                       title="Exportar todos los cierres a Excel (CSV)"
                     >
                       <Icon name="download" size={10}/> 📊 Exportar Historial CSV
                     </button>
                   )}
                 </div>
               </div>

                {/* Multiselect Toolbar */}
                {sessions.length > 0 && (
                  <div className="bg-[#0b0518] p-4 rounded-2xl border border-purple-500/20 flex flex-wrap items-center justify-between gap-3">
                    <label className="flex items-center gap-2.5 text-xs font-black uppercase text-purple-200 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={sessions.length > 0 && sessions.every(s => selectedSessionIds.includes(s.firestoreId))}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedSessionIds(sessions.map(s => s.firestoreId));
                          } else {
                            setSelectedSessionIds([]);
                          }
                        }}
                        className="w-4 h-4 accent-purple-600 rounded cursor-pointer"
                      />
                      <span>Seleccionar Todos los Turnos ({sessions.length})</span>
                    </label>

                    {selectedSessionIds.length > 0 && (
                      <div className="flex items-center gap-3">
                        <span className="text-xs font-black text-slate-400 uppercase">
                          {selectedSessionIds.length} seleccionados
                        </span>
                        <button
                          onClick={handleDeleteSelectedSessions}
                          className="px-4 py-2 bg-red-600 hover:bg-red-500 text-white rounded-xl font-black text-xs uppercase flex items-center gap-1.5 transition-all shadow-md shadow-red-600/30 cursor-pointer"
                        >
                          <Icon name="delete" size={10}/> Eliminar Seleccionados ({selectedSessionIds.length})
                        </button>
                      </div>
                    )}
                  </div>
                )}

               {sessions.length === 0 ? (
                 <div className="bg-[#0b0518] p-12 rounded-[40px] border border-purple-500/20 text-center space-y-3">
                   <Icon name="history_toggle_off" size={48} className="mx-auto text-slate-500"/>
                   <div className="font-black text-slate-200 text-lg uppercase">No hay turnos cerrados registrados</div>
                   <div className="text-xs font-bold text-slate-400">Los turnos se archivarán aquí cuando realice el "Cierre de Caja".</div>
                 </div>
               ) : (
                 <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                   {sessions.map(session => {
                      const isSelected = selectedSessionIds.includes(session.firestoreId);
                      return (
                       <div key={session.firestoreId} className={`bg-[#0b0518] p-8 rounded-[40px] border shadow-sm flex flex-col justify-between transition-all ${
                         isSelected ? 'border-purple-500 bg-[#120726]' : 'border-purple-500/20 hover:border-purple-500/40'
                       }`}>
                        <div className="space-y-4">
                          <div className="flex justify-between items-start border-b border-purple-500/20 pb-4">
                            <div className="flex items-start gap-2.5">
                               <input
                                 type="checkbox"
                                 checked={isSelected}
                                 onChange={(e) => {
                                   if (e.target.checked) {
                                     setSelectedSessionIds(prev => [...prev, session.firestoreId]);
                                   } else {
                                     setSelectedSessionIds(prev => prev.filter(id => id !== session.firestoreId));
                                   }
                                 }}
                                 className="mt-1 w-4 h-4 accent-purple-600 rounded cursor-pointer shrink-0"
                               />
                               <div>
                                 <div className="text-lg font-black text-white">{new Date(session.closedAt).toLocaleDateString()} {new Date(session.closedAt).toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'})}</div>
                                 <div className="text-[10px] font-bold text-slate-400 uppercase mt-0.5">Turno Archivado</div>
                               </div>
                            </div>
                            <div className="flex items-center gap-2">
                              <button 
                                onClick={() => handlePrintClosureReport(session, 'full')} 
                                className="p-2.5 bg-purple-600 text-slate-950 hover:bg-purple-400 rounded-2xl transition-all flex items-center gap-1.5 px-3 text-xs font-black uppercase shadow-xs" 
                                title="Imprimir Informe Completo de Contabilidad (A4)"
                              >
                                <Icon name="print" size={10}/> A4
                              </button>
                              <button 
                                onClick={() => handlePrintClosureReport(session, 'thermal')} 
                                className="p-2.5 bg-[#06020e] hover:bg-[#160829] text-purple-300 border border-purple-500/30 rounded-2xl transition-all flex items-center gap-1.5 px-3 text-xs font-black uppercase shadow-xs" 
                                title="Imprimir Ticket Térmico Resumen (80mm)"
                              >
                                <Icon name="receipt" size={10}/> Ticket
                              </button>
                            </div>
                          </div>

                          <div className="grid grid-cols-2 gap-4">
                            <div className="bg-[#06020e] p-4 rounded-xl border border-purple-500/20">
                              <div className="text-[9px] font-black text-slate-400 uppercase">VENTAS TOTALES</div>
                              <div className="text-2xl font-black text-white">${session.totalSales}</div>
                              {session.totalTips ? <div className="text-[10px] font-bold text-purple-300 mt-0.5">+ ${session.totalTips} Propina</div> : null}
                            </div>
                            <div className="bg-[#06020e] p-4 rounded-xl border border-purple-500/20">
                              <div className="text-[9px] font-black text-purple-400 uppercase">CAJA FINAL</div>
                              <div className="text-2xl font-black text-purple-400">${session.finalCash}</div>
                              <div className="text-[10px] font-bold text-slate-400 mt-0.5">Ini: ${session.initialCash || 0}</div>
                            </div>
                          </div>

                          {session.notes && (
                            <div className="p-3 bg-[#06020e] rounded-2xl text-[11px] font-bold text-slate-300 border border-purple-500/20">
                              📝 {session.notes}
                            </div>
                          )}
                        </div>

                        {/* Edit & Delete Buttons for Session */}
                        <div className="mt-6 pt-4 border-t border-purple-500/20 flex gap-2">
                          <button 
                            onClick={() => handleOpenEditSession(session)} 
                            className="flex-1 py-2.5 bg-[#160829] hover:bg-[#220c40] text-purple-300 border border-purple-500/20 rounded-xl text-xs font-black uppercase transition-all flex items-center justify-center gap-1.5"
                          >
                            <Icon name="edit" size={10}/> Editar Cierre
                          </button>
                          <button 
                            onClick={() => handleDeleteSession(session.firestoreId)} 
                            className="px-4 py-2.5 bg-red-950/40 hover:bg-red-900/60 text-red-400 border border-red-500/30 rounded-xl text-xs font-black uppercase transition-all flex items-center justify-center gap-1"
                            title="Eliminar este cierre del historial"
                          >
                            <Icon name="delete" size={10}/>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                 </div>
               )}
             </div>
          </div>
        )}


        {/* Auditoría: visible sólo al administrador */}
        {activeTab === 'audit' && currentUser.role === 'admin' && (
          <div className="p-4 sm:p-6 h-full overflow-y-auto bg-[#040108] text-slate-100 custom-dark-scrollbar">
            <div className="max-w-[1500px] mx-auto space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-purple-500/20 pb-4">
                <div>
                  <div className="text-[9px] font-black uppercase tracking-[0.2em] text-purple-400">Control del dueño</div>
                  <h1 className="text-2xl sm:text-3xl font-black uppercase text-white flex items-center gap-2">
                    <Icon name="fact_check" size={28} className="text-purple-300"/> Auditoría de Pedidos
                  </h1>
                  <p className="text-[10px] font-bold uppercase text-slate-500 mt-1">
                    Ediciones y borrados quedan registrados. Los cambios de la cajera generan alerta al administrador.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={markAuditSeen}
                  className="h-10 px-4 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-[10px] font-black uppercase"
                >
                  Marcar alertas como vistas
                </button>
              </div>

              {auditLogs.length === 0 ? (
                <div className="rounded-[28px] border border-purple-500/20 bg-[#0b0518] p-10 text-center">
                  <Icon name="fact_check" size={40} className="mx-auto text-slate-600"/>
                  <div className="mt-3 text-sm font-black uppercase text-slate-400">Todavía no hay movimientos auditados</div>
                </div>
              ) : (
                <div className="space-y-2">
                  {auditLogs.map(log => {
                    const isUnreadAlert = !!log.requiresAdminReview && Number(log.createdAt || 0) > auditLastSeen;
                    return (
                      <div
                        key={log.firestoreId}
                        className={`rounded-2xl border p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                          isUnreadAlert
                            ? 'bg-red-950/20 border-red-500/40'
                            : 'bg-[#0b0518] border-purple-500/20'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={`text-[10px] font-black uppercase px-2 py-1 rounded-lg border ${
                              String(log.action || '').includes('BORRADO')
                                ? 'bg-red-950/50 text-red-300 border-red-500/30'
                                : 'bg-purple-950/60 text-purple-200 border-purple-500/30'
                            }`}>
                              {String(log.action || '').replace(/_/g, ' ')}
                            </span>
                            <span className="text-sm font-black text-white">Pedido #{log.orderId}</span>
                            {isUnreadAlert && (
                              <span className="text-[8px] font-black uppercase px-2 py-1 rounded-full bg-red-600 text-white">
                                Nueva alerta
                              </span>
                            )}
                          </div>
                          <div className="mt-2 text-[10px] font-bold text-slate-400">
                            {log.actorDisplayName || log.actorUsername || 'Usuario'} · {log.actorRole || 'sin rol'}
                          </div>
                          <div className="mt-1 text-[9px] text-slate-500">
                            {log.createdAt ? new Date(log.createdAt).toLocaleString('es-UY') : ''}
                          </div>
                        </div>
                        <div className="text-[9px] font-mono text-slate-400 bg-[#06020e] border border-purple-500/15 rounded-xl px-3 py-2 max-w-full sm:max-w-[520px] overflow-x-auto">
                          {JSON.stringify(log.details || {})}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Support & Diagnostics Tab */}
        {activeTab === 'support' && (
          <SupportTab
            tickets={supportTickets}
            onCreateTicket={handleCreateTicket}
            onUpdateTicketStatus={handleUpdateTicketStatus}
            showMessage={showMessage}
          />
        )}

        {/* Operations Manual & Guides Tab */}
        {activeTab === 'manual' && (
          <OperationsManualTab
            showMessage={showMessage}
            setActiveTab={setActiveTab}
          />
        )}
      </main>

      {/* Edit Order Modal */}
      {editOrderModal.isOpen && editOrderModal.order && (
        <div className="fixed inset-0 bg-[#06020e]/85 backdrop-blur-md flex items-center justify-center z-[1100] p-4">
          <div className="bg-[#0d061c] rounded-[35px] p-6 sm:p-8 max-w-xl w-full flex flex-col shadow-2xl space-y-5 max-h-[92vh] overflow-y-auto no-scrollbar border border-purple-500/40 text-slate-100">
            <div className="flex items-center justify-between border-b border-purple-500/20 pb-3">
              <div>
                <h3 className="text-xl font-black text-white uppercase flex items-center gap-2">
                  <Icon name="payments" className="text-purple-400" size={24}/>
                  Cobrar Orden {editOrderModal.order.id}
                </h3>
                <div className="text-[11px] font-bold text-slate-400 uppercase mt-0.5">
                  {editOrderModal.order.client?.name || 'Cliente General'} {editOrderModal.order.type ? `• (${editOrderModal.order.type})` : ''}
                </div>
              </div>
              <button 
                onClick={() => setEditOrderModal({isOpen:false, order:null, cashReceived:'', tip:'0', voucherDelivered: true, transferConfirmed: true, selectedPaymentMethod: 'Efectivo'})} 
                className="p-1 text-slate-400 hover:text-white"
              >
                <Icon name="close" size={22}/>
              </button>
            </div>

            {/* Total Display */}
            <div className="bg-[#06020e] border border-purple-500/30 text-white p-5 rounded-[24px] flex items-center justify-between shadow-lg">
              <div>
                <div className="text-[10px] font-black uppercase text-slate-400 tracking-wider">Monto a Cobrar</div>
                <div className="text-4xl font-black text-purple-400">${editOrderModal.order.total}</div>
              </div>
              {editOrderModal.selectedPaymentMethod === 'Efectivo' && editOrderModal.cashReceived && parseFloat(editOrderModal.cashReceived) >= editOrderModal.order.total && (
                <div className="bg-purple-950/80 border border-purple-400/40 p-2.5 rounded-xl text-right">
                  <div className="text-[9px] font-black uppercase text-purple-300">Vuelto a entregar</div>
                  <div className="text-xl font-black text-white">
                    ${(parseFloat(editOrderModal.cashReceived) - editOrderModal.order.total).toFixed(0)}
                  </div>
                </div>
              )}
            </div>

            {/* Payment Method Selector */}
            <div className="space-y-2">
              <label className="text-[11px] font-black uppercase text-slate-300 flex items-center gap-1.5">
                <Icon name="credit_card" size={16} className="text-purple-400"/> Forma de Pago
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {['Efectivo', 'Débito', 'Crédito', 'Transferencia', 'Mercado Pago'].map(method => {
                  const isSelected = editOrderModal.selectedPaymentMethod === method;
                  return (
                    <button
                      key={method}
                      type="button"
                      onClick={() => setEditOrderModal({ ...editOrderModal, selectedPaymentMethod: method })}
                      className={`p-3 rounded-2xl font-black text-xs uppercase border-2 transition-all flex items-center justify-center gap-1.5 shadow-xs ${
                        isSelected 
                          ? 'bg-purple-600 text-slate-950 border-purple-400 shadow-md shadow-purple-500/20' 
                          : 'bg-[#06020e] text-slate-300 border-purple-500/20 hover:border-purple-500/40'
                      }`}
                    >
                      <Icon 
                        name={
                          method === 'Efectivo' ? 'payments' : 
                          method === 'Transferencia' ? 'account_balance' : 
                          method === 'Mercado Pago' ? 'qr_code_2' : 'credit_card'
                        } 
                        size={16}
                      />
                      {method}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Efectivo input & presets */}
            {editOrderModal.selectedPaymentMethod === 'Efectivo' && (
              <div className="bg-[#06020e] border border-purple-500/30 p-4 rounded-[24px] space-y-3">
                <label className="text-[10px] font-black uppercase text-purple-400 flex items-center gap-1">
                  <Icon name="monetization_on" size={10} className="text-purple-400"/> Efectivo Recibido ($)
                </label>
                <input
                  type="number"
                  placeholder={`Monto recibido (Ej: ${editOrderModal.order.total})`}
                  value={editOrderModal.cashReceived}
                  onChange={e => setEditOrderModal({ ...editOrderModal, cashReceived: e.target.value })}
                  className="w-full p-3 bg-[#0d061c] border border-purple-500/40 text-purple-200 rounded-2xl text-lg font-black outline-none focus:border-purple-400"
                />
                <div className="flex gap-2">
                  {[editOrderModal.order.total, 500, 1000, 2000].map(val => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setEditOrderModal({ ...editOrderModal, cashReceived: val.toString() })}
                      className="px-3 py-1.5 bg-[#160829] border border-purple-500/30 rounded-xl text-[10px] font-black uppercase hover:bg-[#220c40] text-purple-300 shadow-xs"
                    >
                      ${val}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Transfer verification checkbox */}
            {editOrderModal.selectedPaymentMethod === 'Transferencia' && (
              <label className="flex items-center gap-2 bg-[#06020e] border border-purple-500/30 p-3 rounded-2xl cursor-pointer">
                <input
                  type="checkbox"
                  checked={editOrderModal.transferConfirmed}
                  onChange={e => setEditOrderModal({ ...editOrderModal, transferConfirmed: e.target.checked })}
                  className="w-4 h-4 accent-purple-600 rounded"
                />
                <span className="text-xs font-black uppercase text-purple-300">Transferencia bancaria recibida y confirmada</span>
              </label>
            )}

            {/* Voucher verification checkbox for delivery debit/credit */}
            {['Débito', 'Crédito'].includes(editOrderModal.selectedPaymentMethod) && editOrderModal.order.type === 'Envío' && (
              <label className="flex items-center gap-2 bg-[#06020e] border border-purple-500/30 p-3 rounded-2xl cursor-pointer">
                <input
                  type="checkbox"
                  checked={editOrderModal.voucherDelivered}
                  onChange={e => setEditOrderModal({ ...editOrderModal, voucherDelivered: e.target.checked })}
                  className="w-4 h-4 accent-purple-600 rounded"
                />
                <span className="text-xs font-black uppercase text-purple-300">Comprobante Posnet / Voucher firmado</span>
              </label>
            )}

            {/* Tip Field */}
            <div className="bg-[#06020e] border border-purple-500/20 p-3 rounded-2xl space-y-1">
              <label className="text-[10px] font-black uppercase text-slate-400 flex items-center gap-1">
                <Icon name="volunteer_activism" size={10}/> Propina (Opcional) ($)
              </label>
              <input
                type="number"
                placeholder="0"
                value={editOrderModal.tip}
                onChange={e => setEditOrderModal({ ...editOrderModal, tip: e.target.value })}
                className="w-full p-2.5 bg-[#0d061c] border border-purple-500/30 text-white rounded-xl text-sm font-black outline-none focus:border-purple-400"
              />
            </div>

            {/* Actions */}
            <div className="flex gap-3 pt-2">
              <button 
                type="button"
                onClick={() => setEditOrderModal({isOpen:false, order:null, cashReceived:'', tip:'0', voucherDelivered: true, transferConfirmed: true, selectedPaymentMethod: 'Efectivo'})} 
                className="flex-1 py-4 bg-[#160829] hover:bg-[#220c40] rounded-2xl font-black uppercase text-xs text-slate-300"
              >
                Cancelar
              </button>
              <button 
                type="button"
                onClick={() => finalizeOrder(editOrderModal.order!, editOrderModal.cashReceived, editOrderModal.tip, editOrderModal.selectedPaymentMethod)} 
                className="flex-1 py-4 bg-purple-600 hover:bg-purple-400 text-slate-950 rounded-2xl font-black uppercase text-xs shadow-lg shadow-purple-500/20 flex items-center justify-center gap-1.5"
              >
                <Icon name="check_circle" size={18}/>
                Confirmar y Cobrar (${editOrderModal.order.total + (parseFloat(editOrderModal.tip) || 0)})
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Topping Modal */}
      {toppingModal.isOpen && toppingModal.item && (
        <div className="fixed inset-0 bg-[#06020e]/90 flex items-center justify-center z-[1100] p-4 backdrop-blur-xl">
          <div className="bg-[#0d061c] rounded-[40px] shadow-2xl max-w-4xl w-full flex flex-col max-h-[90vh] border border-purple-500/40 text-slate-100">
            <div className="bg-[#06020e] text-white p-6 flex justify-between items-center rounded-t-[40px] border-b border-purple-500/20">
              <div>
                <h3 className="font-black uppercase text-xl flex items-center gap-2"><Icon name="local_pizza" className="text-purple-400"/> {toppingModal.item.name}</h3>
                <p className="text-[11px] font-black text-purple-400 uppercase mt-1">Seleccionados: {toppingModal.selectedToppings.length} de {(toppingModal.item.maxToppings || 4) * toppingModal.quantity}</p>
              </div>
              <button onClick={()=>setToppingModal({isOpen:false, item:null, selectedToppings:[], quantity: 1})} className="p-2 bg-white/10 rounded-xl hover:bg-red-600"><Icon name="close" size={20}/></button>
            </div>
            <div className="p-6 bg-[#06020e] flex-1 overflow-y-auto no-scrollbar">
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                {visibleGustos.map(t => {
                  const sel = toppingModal.selectedToppings.some(x=>x.id===t.id);
                  return (
                      <button key={t.id} onClick={() => setToppingModal({...toppingModal, selectedToppings: sel ? toppingModal.selectedToppings.filter(x=>x.id!==t.id) : [...toppingModal.selectedToppings, t]})} className={`p-4 rounded-[20px] border-2 font-black uppercase text-[11px] transition-all flex flex-col items-center justify-center text-center ${sel ? 'bg-purple-600 border-purple-400 text-slate-950 font-black shadow-md shadow-purple-500/20' : 'bg-[#0d061c] border-purple-500/20 text-slate-300 hover:border-purple-500/40'}`}>
                        <span>{t.name}</span>
                        {t.price > 0 && <span className={`text-[10px] ${sel ? 'text-slate-900 font-bold' : 'text-purple-400'}`}>(+${t.price})</span>}
                      </button>
                  );
                })}
              </div>
            </div>
            <div className="p-6 border-t border-purple-500/20 bg-[#06020e] shrink-0 rounded-b-[40px]">
              <button onClick={()=>{addToCart(toppingModal.item, toppingModal.selectedToppings, toppingModal.quantity); setToppingModal({isOpen:false, item:null, selectedToppings:[], quantity: 1});}} className={`w-full py-5 text-slate-950 rounded-[25px] font-black uppercase text-xs bg-purple-600 hover:bg-purple-400 shadow-md shadow-purple-500/20`}>
                Agregar al Carrito - Total: ${Math.round((toppingModal.item.price * toppingModal.quantity) + calculateToppingsCost(toppingModal.item, toppingModal.selectedToppings))}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Manual Menu Shortages Modal */}
      {shortageModalOpen && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center z-[1150] p-4">
          <div className="bg-[#0b0518] border border-amber-500/30 rounded-[28px] p-5 max-w-2xl w-full shadow-2xl text-slate-100 max-h-[88vh] overflow-y-auto custom-dark-scrollbar">
            <div className="flex items-start justify-between gap-4 mb-5">
              <div>
                <div className="text-[10px] font-black uppercase tracking-[0.18em] text-amber-300">Control manual</div>
                <h3 className="text-xl font-black text-white">Faltantes del menú</h3>
                <p className="text-[11px] text-slate-400 mt-1">Ej.: roquefort, aceitunas, muzzarella. El POS avisa o bloquea productos que lo incluyan.</p>
              </div>
              <button onClick={() => setShortageModalOpen(false)} className="w-9 h-9 rounded-xl bg-white/5 hover:bg-red-950 text-slate-300 hover:text-red-300 flex items-center justify-center">
                <Icon name="close" size={18}/>
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-[1.2fr_.8fr] gap-3">
              <div>
                <label className="text-[9px] font-black uppercase text-slate-400">Ingrediente / producto faltante</label>
                <input
                  value={shortageForm.keyword}
                  onChange={e => setShortageForm(prev => ({ ...prev, keyword: e.target.value }))}
                  placeholder="Ej: Roquefort"
                  className="mt-1 w-full h-10 px-3 rounded-xl bg-[#040108] border border-purple-500/25 text-white text-sm font-semibold outline-none focus:border-amber-400"
                />
              </div>
              <div>
                <label className="text-[9px] font-black uppercase text-slate-400">Acción</label>
                <div className="mt-1 grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setShortageForm(prev => ({ ...prev, mode: 'warn' }))}
                    className={`h-10 rounded-xl border text-[10px] font-black uppercase ${shortageForm.mode === 'warn' ? 'bg-amber-500 text-black border-amber-300' : 'bg-[#040108] text-amber-200 border-amber-500/25'}`}
                  >Avisar</button>
                  <button
                    type="button"
                    onClick={() => setShortageForm(prev => ({ ...prev, mode: 'block' }))}
                    className={`h-10 rounded-xl border text-[10px] font-black uppercase ${shortageForm.mode === 'block' ? 'bg-red-600 text-white border-red-300' : 'bg-[#040108] text-red-300 border-red-500/25'}`}
                  >Bloquear</button>
                </div>
              </div>
            </div>

            <div className="mt-3">
              <label className="text-[9px] font-black uppercase text-slate-400">Nota opcional</label>
              <input
                value={shortageForm.note}
                onChange={e => setShortageForm(prev => ({ ...prev, note: e.target.value }))}
                placeholder="Ej: avisar al cliente que sale sin roquefort"
                className="mt-1 w-full h-10 px-3 rounded-xl bg-[#040108] border border-purple-500/25 text-white text-sm font-semibold outline-none focus:border-amber-400"
              />
            </div>

            <button
              type="button"
              onClick={handleAddMenuShortage}
              className="mt-3 w-full h-10 rounded-xl bg-amber-500 hover:bg-amber-400 text-black font-black uppercase text-[10px]"
            >
              + Activar faltante
            </button>

            <div className="mt-5 space-y-2">
              {menuShortages.length === 0 ? (
                <div className="p-5 rounded-2xl border border-dashed border-purple-500/25 text-center text-sm text-slate-500">No hay faltantes cargados.</div>
              ) : menuShortages.map(rule => (
                <div key={rule.id} className={`p-3 rounded-2xl border flex items-center gap-3 ${rule.active ? (rule.mode === 'block' ? 'bg-red-950/25 border-red-500/30' : 'bg-amber-950/25 border-amber-500/30') : 'bg-[#06020e] border-purple-500/20 opacity-60'}`}>
                  <div className="flex-1 min-w-0">
                    <div className="font-semibold text-white text-sm">{rule.keyword}</div>
                    <div className="text-[9px] font-bold uppercase mt-0.5 text-slate-400">
                      {rule.mode === 'block' ? 'Bloquea venta' : 'Avisa antes de agregar'}{rule.note ? ` • ${rule.note}` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleToggleMenuShortage(rule.id)}
                    className={`h-8 px-3 rounded-lg text-[9px] font-black uppercase border ${rule.active ? 'bg-emerald-950/40 text-emerald-300 border-emerald-500/30' : 'bg-slate-900 text-slate-300 border-slate-700'}`}
                  >
                    {rule.active ? 'Activo' : 'Pausado'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteMenuShortage(rule.id)}
                    className="w-8 h-8 rounded-lg bg-red-950/40 text-red-300 border border-red-500/25 flex items-center justify-center"
                  >
                    <Icon name="delete" size={13}/>
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* New Stock Item Modal */}
      {newStockItemModal && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center z-[1100] p-4">
          <div className="bg-[#0b0518] border border-purple-500/30 rounded-[40px] p-8 max-w-md w-full shadow-2xl space-y-6 text-slate-100">
            <h3 className="text-2xl font-black uppercase text-white">Nuevo Artículo de Stock</h3>
            <div className="space-y-3">
              <div>
                <label className="text-[10px] font-black uppercase text-slate-400">Nombre del Artículo</label>
                <input 
                  type="text" 
                  placeholder="Ej: Muzzarella, Figaza, Refresco..." 
                  value={newStockItemForm.name} 
                  onChange={e => setNewStockItemForm({ ...newStockItemForm, name: e.target.value })} 
                  className="w-full p-4 bg-[#040108] border-2 border-purple-500/20 text-white rounded-2xl font-black text-sm uppercase outline-none focus:border-purple-400"
                />
              </div>
              <div>
                <label className="text-[10px] font-black uppercase text-slate-400">Categoría</label>
                <select 
                  value={newStockItemForm.category} 
                  onChange={e => {
                    const cat = e.target.value;
                    let defaultUnit = 'Unidades';
                    if (cat === 'Pizzas' || cat === 'Figazas') defaultUnit = 'Metros';
                    else if (cat === 'Fainá') defaultUnit = 'Porciones';
                    setNewStockItemForm({ ...newStockItemForm, category: cat, unit: defaultUnit });
                  }}
                  className="w-full p-4 bg-[#040108] border-2 border-purple-500/20 text-white rounded-2xl font-black text-sm uppercase outline-none focus:border-purple-400"
                >
                  <option value="Pizzas" className="bg-[#0b0518] text-white">Pizzas (Metros)</option>
                  <option value="Figazas" className="bg-[#0b0518] text-white">Figazas (Metros)</option>
                  <option value="Fainá" className="bg-[#0b0518] text-white">Fainá (Porciones)</option>
                  <option value="Pizzetas" className="bg-[#0b0518] text-white">Pizzetas (Unidades)</option>
                  <option value="Sándwiches" className="bg-[#0b0518] text-white">Sándwiches (Unidades)</option>
                  <option value="Postres" className="bg-[#0b0518] text-white">Postres (Unidades)</option>
                  <option value="Bebidas" className="bg-[#0b0518] text-white">Bebidas (Unidades)</option>
                  <option value="Insumos" className="bg-[#0b0518] text-white">Insumos (Unidades)</option>
                </select>
              </div>
              <div>
                <label className="text-[10px] font-black uppercase text-slate-400">Unidad de Medida</label>
                <select 
                  value={newStockItemForm.unit} 
                  onChange={e => setNewStockItemForm({ ...newStockItemForm, unit: e.target.value })}
                  className="w-full p-4 bg-[#040108] border-2 border-purple-500/20 text-white rounded-2xl font-black text-sm uppercase outline-none focus:border-purple-400"
                >
                  <option value="Metros" className="bg-[#0b0518] text-white">Metros (m)</option>
                  <option value="Porciones" className="bg-[#0b0518] text-white">Porciones</option>
                  <option value="Unidades" className="bg-[#0b0518] text-white">Unidades (u)</option>
                </select>
              </div>
            </div>
            <div className="flex gap-3">
              <button onClick={() => setNewStockItemModal(false)} className="flex-1 py-4 bg-[#160829] text-slate-300 hover:bg-[#220c40] rounded-2xl font-black uppercase text-xs">Cancelar</button>
              <button onClick={handleCreateStockItem} className="flex-1 py-4 bg-purple-600 text-slate-950 rounded-2xl font-black uppercase text-xs hover:bg-purple-400 shadow-md shadow-purple-500/20">Guardar</button>
            </div>
          </div>
        </div>
      )}

      {/* New Client Modal */}
      {newClientModal && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center z-[1100] p-4">
          <div className="bg-[#0b0518] border border-purple-500/30 rounded-[40px] p-8 max-w-md w-full shadow-2xl space-y-6 text-slate-100">
            <h3 className="text-2xl font-black uppercase text-white">Registrar Cliente</h3>
            <div className="space-y-3">
              <input type="text" placeholder="Nombre completo" value={newClientForm.name} onChange={e => setNewClientForm({ ...newClientForm, name: e.target.value })} className="w-full p-4 bg-[#040108] border-2 border-purple-500/20 text-white rounded-2xl font-black text-sm uppercase outline-none focus:border-purple-400"/>
              <input type="text" placeholder="Teléfono" value={newClientForm.phone} onChange={e => setNewClientForm({ ...newClientForm, phone: e.target.value })} className="w-full p-4 bg-[#040108] border-2 border-purple-500/20 text-white rounded-2xl font-black text-sm outline-none focus:border-purple-400"/>
              <input type="text" placeholder="Dirección" value={newClientForm.address} onChange={e => setNewClientForm({ ...newClientForm, address: e.target.value })} className="w-full p-4 bg-[#040108] border-2 border-purple-500/20 text-white rounded-2xl font-black text-sm uppercase outline-none focus:border-purple-400"/>
              <input type="text" placeholder="Zona (Barrio)" value={newClientForm.zone} onChange={e => setNewClientForm({ ...newClientForm, zone: e.target.value })} className="w-full p-4 bg-[#040108] border-2 border-purple-500/20 text-white rounded-2xl font-black text-sm uppercase outline-none focus:border-purple-400"/>
            </div>
            <div className="flex gap-3">
              <button onClick={() => setNewClientModal(false)} className="flex-1 py-4 bg-[#160829] text-slate-300 hover:bg-[#220c40] rounded-2xl font-black uppercase text-xs">Cancelar</button>
              <button onClick={handleCreateClient} className="flex-1 py-4 bg-purple-600 text-slate-950 rounded-2xl font-black uppercase text-xs hover:bg-purple-400 shadow-md shadow-purple-500/20">Guardar Cliente</button>
            </div>
          </div>
        </div>
      )}

      {/* New Product Modal */}
      {newProductModal && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center z-[1100] p-4">
          <div className="bg-[#0b0518] border-2 border-purple-500/40 rounded-[36px] p-6 sm:p-8 max-w-lg w-full shadow-2xl space-y-5 text-slate-100 animate-in zoom-in-95">
            <div className="flex items-center justify-between border-b border-purple-500/20 pb-3">
              <h3 className="text-xl sm:text-2xl font-black uppercase text-white flex items-center gap-2">
                <Icon name="add_circle" size={24} className="text-purple-400" /> Nuevo Producto
              </h3>
              <button 
                onClick={() => setNewProductModal(false)}
                className="p-1.5 text-slate-400 hover:text-white rounded-xl hover:bg-white/5 cursor-pointer"
              >
                <Icon name="close" size={20} />
              </button>
            </div>

            <form onSubmit={(e) => { e.preventDefault(); handleCreateProduct(); }} className="space-y-4 text-left">
              {/* Category Selector */}
              <div className="space-y-1.5">
                <label className="text-[10px] font-black uppercase text-purple-300 flex items-center gap-1">
                  <Icon name="category" size={10} className="text-purple-400" /> Categoría del Producto *
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 max-h-36 overflow-y-auto p-1 bg-[#040108] rounded-xl border border-purple-500/20">
                  {Array.from(new Set([
                    'pizzas', 'pizzetas', 'fainas', 'calzones', 'sandwiches', 'empanadas', 'bebidas', 'postres', 'promociones', 'otros',
                    ...Object.keys(menu)
                  ])).map(cat => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setNewProductForm({ ...newProductForm, category: cat })}
                      className={`p-2 rounded-lg text-xs font-black uppercase transition-all cursor-pointer border text-center ${
                        newProductForm.category.toLowerCase() === cat.toLowerCase()
                          ? 'bg-purple-600 text-slate-950 border-purple-400 shadow-sm'
                          : 'bg-[#0b0518] text-slate-300 border-purple-500/15 hover:border-purple-400 hover:text-white'
                      }`}
                    >
                      {cat}
                    </button>
                  ))}
                </div>
                <input 
                  type="text" 
                  placeholder="O escribir otra categoría personalizada..." 
                  value={newProductForm.category} 
                  onChange={e => setNewProductForm({ ...newProductForm, category: e.target.value })} 
                  className="w-full p-2.5 bg-[#040108] border border-purple-500/30 text-purple-200 rounded-xl text-xs font-black uppercase outline-none focus:border-purple-400"
                />
              </div>

              {/* Name */}
              <div className="space-y-1">
                <label className="text-[10px] font-black uppercase text-purple-300">Nombre del Producto *</label>
                <input 
                  type="text" 
                  placeholder="Ej: Pizza Muzzarella con Panceta, Coca-Cola 1.5L..." 
                  value={newProductForm.name} 
                  onChange={e => setNewProductForm({ ...newProductForm, name: e.target.value })} 
                  className="w-full p-3 bg-[#040108] border border-purple-500/30 text-white rounded-xl text-sm font-black uppercase outline-none focus:border-purple-400"
                  required
                />
              </div>

              {/* Description */}
              <div className="space-y-1">
                <label className="text-[10px] font-black uppercase text-slate-400">Descripción o Ingredientes (Opcional)</label>
                <input 
                  type="text" 
                  placeholder="Ej: Salsa de tomate artesanal, muzzarella y orégano" 
                  value={newProductForm.desc} 
                  onChange={e => setNewProductForm({ ...newProductForm, desc: e.target.value })} 
                  className="w-full p-3 bg-[#040108] border border-purple-500/30 text-white rounded-xl text-xs outline-none focus:border-purple-400"
                />
              </div>

              {/* Price */}
              <div className="space-y-1">
                <label className="text-[10px] font-black uppercase text-emerald-400">Precio en Pesos ($) *</label>
                <input 
                  type="number" 
                  placeholder="Ej: 450" 
                  value={newProductForm.price} 
                  onChange={e => setNewProductForm({ ...newProductForm, price: e.target.value })} 
                  className="w-full p-3 bg-[#040108] border border-emerald-500/40 text-emerald-300 rounded-xl text-lg font-black font-mono outline-none focus:border-emerald-400"
                  required
                  min="0"
                  step="1"
                />
              </div>

              {/* Product Type Options */}
              <div className="grid grid-cols-3 gap-2 pt-1">
                <label className="flex items-center gap-1.5 p-2 bg-[#040108] border border-purple-500/20 rounded-xl cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={newProductForm.isMeter}
                    onChange={e => setNewProductForm({ ...newProductForm, isMeter: e.target.checked, isPortion: false })}
                    className="accent-purple-600 rounded cursor-pointer"
                  />
                  <span className="text-[10px] font-black uppercase text-slate-300">Por Metro</span>
                </label>
                <label className="flex items-center gap-1.5 p-2 bg-[#040108] border border-purple-500/20 rounded-xl cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={newProductForm.isPortion}
                    onChange={e => setNewProductForm({ ...newProductForm, isPortion: e.target.checked, isMeter: false })}
                    className="accent-purple-600 rounded cursor-pointer"
                  />
                  <span className="text-[10px] font-black uppercase text-slate-300">Por Porción</span>
                </label>
                <label className="flex items-center gap-1.5 p-2 bg-[#040108] border border-purple-500/20 rounded-xl cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={newProductForm.hasToppings}
                    onChange={e => setNewProductForm({ ...newProductForm, hasToppings: e.target.checked })}
                    className="accent-purple-600 rounded cursor-pointer"
                  />
                  <span className="text-[10px] font-black uppercase text-purple-300">Gustos</span>
                </label>
              </div>

              {/* Actions */}
              <div className="flex gap-3 pt-3">
                <button 
                  type="button"
                  onClick={() => setNewProductModal(false)} 
                  className="flex-1 py-3.5 bg-[#160829] text-slate-300 hover:bg-[#220c40] rounded-2xl font-black uppercase text-xs cursor-pointer border border-purple-500/30"
                >
                  Cancelar
                </button>
                <button 
                  type="submit"
                  className="flex-1 py-3.5 bg-purple-600 hover:bg-purple-400 text-slate-950 rounded-2xl font-black uppercase text-xs shadow-lg shadow-purple-500/25 transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Icon name="check" size={16} /> Agregar al Menú
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Notes Modal */}
      {notesModal.isOpen && notesModal.order && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center z-[1100] p-4">
          <div className="bg-[#0b0518] border border-purple-500/40 rounded-[35px] p-8 max-w-md w-full shadow-2xl space-y-5 text-slate-100">
            <div className="flex items-center justify-between border-b border-purple-500/20 pb-3">
              <h3 className="text-lg font-black uppercase text-white flex items-center gap-2">
                <Icon name="description" className="text-purple-300" size={20}/>
                Notas de Comanda {notesModal.order.id}
              </h3>
              <button onClick={() => setNotesModal({ isOpen: false, order: null, text: '' })} className="p-1 text-slate-400 hover:text-white">
                <Icon name="close" size={20}/>
              </button>
            </div>
            <div className="space-y-2">
              <div className="text-[10px] font-black uppercase text-slate-400 bg-[#040108] p-2.5 rounded-xl border border-purple-500/20">
                Cliente: {notesModal.order.client?.name || 'General'}
              </div>
              <textarea
                rows={4}
                placeholder="Escriba observaciones para cocina, mostrador o delivery..."
                value={notesModal.text}
                onChange={e => setNotesModal({ ...notesModal, text: e.target.value })}
                className="w-full p-4 bg-[#040108] border-2 border-purple-500/20 text-white rounded-2xl text-xs font-bold outline-none focus:border-purple-300 resize-none uppercase"
              />
            </div>
            <div className="flex gap-3">
              <button onClick={() => setNotesModal({ isOpen: false, order: null, text: '' })} className="flex-1 py-3.5 bg-[#160829] text-slate-300 hover:bg-[#220c40] rounded-2xl font-black uppercase text-xs">
                Cancelar
              </button>
              <button
                onClick={async () => {
                  if (!notesModal.order) return;
                  try {
                    await updateDoc(doc(db, 'artifacts', appId, 'public', 'data', 'orders', notesModal.order.firestoreId), { notes: notesModal.text });
                    await writeOrderAudit('NOTA_DE_PEDIDO_EDITADA', notesModal.order, {
                      notes: notesModal.text
                    }, currentUser.role === 'cajero' || currentUser.role === 'mozo');
                    setNotesModal({ isOpen: false, order: null, text: '' });
                    showMessage("Notas de la comanda actualizadas");
                  } catch (e: any) {
                    showMessage("Error al guardar notas: " + e.message, "error");
                  }
                }}
                className="flex-1 py-3.5 bg-purple-600 hover:bg-purple-300 text-slate-950 font-black uppercase text-xs shadow-md shadow-purple-500/20"
              >
                Guardar Notas
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Client Modal */}
      {editingClient && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center z-[1100] p-4">
          <div className="bg-[#0b0518] border border-purple-500/30 rounded-[40px] p-8 max-w-md w-full shadow-2xl space-y-6 text-slate-100">
            <h3 className="text-2xl font-black uppercase text-white">Editar Cliente</h3>
            <div className="space-y-3">
              <input type="text" placeholder="Nombre completo" value={editingClient.name} onChange={e => setEditingClient({ ...editingClient, name: e.target.value })} className="w-full p-4 bg-[#040108] border-2 border-purple-500/20 text-white rounded-2xl font-black text-sm uppercase outline-none focus:border-purple-400"/>
              <input type="text" placeholder="Teléfono" value={editingClient.phone || ''} onChange={e => setEditingClient({ ...editingClient, phone: e.target.value })} className="w-full p-4 bg-[#040108] border-2 border-purple-500/20 text-white rounded-2xl font-black text-sm outline-none focus:border-purple-400"/>
              <input type="text" placeholder="Dirección" value={editingClient.address || ''} onChange={e => setEditingClient({ ...editingClient, address: e.target.value })} className="w-full p-4 bg-[#040108] border-2 border-purple-500/20 text-white rounded-2xl font-black text-sm uppercase outline-none focus:border-purple-400"/>
              <input type="text" placeholder="Zona (Barrio)" value={editingClient.zone || ''} onChange={e => setEditingClient({ ...editingClient, zone: e.target.value })} className="w-full p-4 bg-[#040108] border-2 border-purple-500/20 text-white rounded-2xl font-black text-sm uppercase outline-none focus:border-purple-400"/>
            </div>
            <div className="flex gap-3">
              <button onClick={() => setEditingClient(null)} className="flex-1 py-4 bg-[#160829] text-slate-300 hover:bg-[#220c40] rounded-2xl font-black uppercase text-xs">Cancelar</button>
              <button onClick={handleUpdateClient} className="flex-1 py-4 bg-purple-600 text-slate-950 rounded-2xl font-black uppercase text-xs hover:bg-purple-400 shadow-md shadow-purple-500/20">Actualizar</button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Product Modal */}
      {editProductModal.isOpen && editProductModal.item && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center z-[1100] p-4">
          <div className="bg-[#0b0518] border border-purple-500/40 rounded-[40px] p-8 max-w-md w-full shadow-2xl space-y-6 text-slate-100">
            <div className="flex items-center justify-between border-b border-purple-500/20 pb-3">
              <h3 className="text-2xl font-black uppercase text-white flex items-center gap-2">
                <Icon name="edit" className="text-purple-300" size={24}/>
                Editar Producto
              </h3>
              <button 
                onClick={() => setEditProductModal({ isOpen: false, category: '', item: null, name: '', price: '', desc: '', isMeter: false, isPortion: false, hasToppings: false })} 
                className="p-1 text-slate-400 hover:text-white"
              >
                <Icon name="close" size={22}/>
              </button>
            </div>
            <div className="space-y-4">
              <div>
                <label className="text-[10px] font-black uppercase text-slate-400">Categoría</label>
                <input 
                  type="text" 
                  disabled 
                  value={editProductModal.category} 
                  className="w-full p-4 bg-[#040108] border-2 border-purple-500/20 rounded-2xl font-black text-sm uppercase text-slate-400 cursor-not-allowed"
                />
              </div>
              <div>
                <label className="text-[10px] font-black uppercase text-slate-400">Nombre del Producto</label>
                <input 
                  type="text" 
                  value={editProductModal.name} 
                  onChange={e => setEditProductModal({ ...editProductModal, name: e.target.value })} 
                  className="w-full p-4 bg-[#040108] border-2 border-purple-500/20 text-white rounded-2xl font-black text-sm uppercase outline-none focus:border-purple-300"
                />
              </div>
              <div>
                <label className="text-[10px] font-black uppercase text-slate-400">Precio ($)</label>
                <input 
                  type="number" 
                  value={editProductModal.price} 
                  onChange={e => setEditProductModal({ ...editProductModal, price: e.target.value })} 
                  className="w-full p-4 bg-[#040108] border-2 border-purple-500/20 text-white rounded-2xl font-black text-sm outline-none focus:border-purple-300"
                />
              </div>
              <div>
                <label className="text-[10px] font-black uppercase text-slate-400">Descripción / Detalles</label>
                <input 
                  type="text" 
                  value={editProductModal.desc} 
                  onChange={e => setEditProductModal({ ...editProductModal, desc: e.target.value })} 
                  className="w-full p-4 bg-[#040108] border-2 border-purple-500/20 text-white rounded-2xl font-black text-sm outline-none focus:border-purple-300"
                />
              </div>
              <div className="grid grid-cols-3 gap-2 pt-1">
                <label className="flex items-center gap-2 p-3 bg-[#040108] border border-purple-500/20 rounded-xl cursor-pointer">
                  <input 
                    type="checkbox" 
                    checked={editProductModal.isMeter} 
                    onChange={e => setEditProductModal({ ...editProductModal, isMeter: e.target.checked })} 
                    className="w-4 h-4 rounded text-blue-500 bg-slate-900 border-purple-500/30"
                  />
                  <span className="text-[11px] font-black uppercase text-slate-200">Metro</span>
                </label>
                <label className="flex items-center gap-2 p-3 bg-[#040108] border border-purple-500/20 rounded-xl cursor-pointer">
                  <input 
                    type="checkbox" 
                    checked={editProductModal.isPortion} 
                    onChange={e => setEditProductModal({ ...editProductModal, isPortion: e.target.checked })} 
                    className="w-4 h-4 rounded text-purple-500 bg-slate-900 border-purple-500/30"
                  />
                  <span className="text-[11px] font-black uppercase text-slate-200">Porción</span>
                </label>
                <label className="flex items-center gap-2 p-3 bg-[#040108] border border-purple-500/20 rounded-xl cursor-pointer">
                  <input 
                    type="checkbox" 
                    checked={editProductModal.hasToppings} 
                    onChange={e => setEditProductModal({ ...editProductModal, hasToppings: e.target.checked })} 
                    className="w-4 h-4 rounded text-purple-600 bg-slate-900 border-purple-500/30"
                  />
                  <span className="text-[11px] font-black uppercase text-slate-200">Gustos</span>
                </label>
              </div>
            </div>
            <div className="flex gap-3 pt-2">
              <button 
                onClick={() => setEditProductModal({ isOpen: false, category: '', item: null, name: '', price: '', desc: '', isMeter: false, isPortion: false, hasToppings: false })} 
                className="flex-1 py-4 bg-[#160829] text-slate-300 hover:bg-[#220c40] rounded-2xl font-black uppercase text-xs transition-all"
              >
                Cancelar
              </button>
              <button 
                onClick={handleSaveEditProduct} 
                className="flex-1 py-4 bg-purple-600 hover:bg-purple-300 text-slate-950 rounded-2xl font-black uppercase text-xs shadow-md shadow-purple-500/20 transition-all"
              >
                Guardar Cambios
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Sale (Order) Modal */}
      {['admin', 'cajero'].includes(currentUser.role) && editSaleModal.isOpen && editSaleModal.order && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center z-[1100] p-4">
          <div className="bg-[#0b0518] border border-blue-500/40 rounded-[40px] p-8 max-w-lg w-full shadow-2xl space-y-6 text-slate-100">
            <div className="flex items-center justify-between border-b border-purple-500/20 pb-3">
              <div>
                <h3 className="text-2xl font-black uppercase text-white flex items-center gap-2">
                  <Icon name="edit" className="text-blue-400" size={24}/>
                  Editar Venta #{editSaleModal.order.id}
                </h3>
                <div className="text-[11px] font-bold text-slate-400 uppercase mt-0.5">
                  Cliente: {editSaleModal.order.client?.name || 'General'}
                </div>
              </div>
              <button 
                onClick={() => setEditSaleModal({ isOpen: false, order: null, paymentMethod: 'Efectivo', total: '', tip: '0', notes: '' })} 
                className="p-1 text-slate-400 hover:text-white"
              >
                <Icon name="close" size={22}/>
              </button>
            </div>
            <div className="space-y-4">
              <div>
                <label className="text-[10px] font-black uppercase text-slate-400">Total Venta ($)</label>
                <input 
                  type="number" 
                  value={editSaleModal.total} 
                  onChange={e => setEditSaleModal({ ...editSaleModal, total: e.target.value })} 
                  className="w-full p-4 bg-[#040108] border-2 border-purple-500/20 text-purple-400 rounded-2xl font-black text-base outline-none focus:border-blue-400"
                />
              </div>
              <div>
                <label className="text-[10px] font-black uppercase text-slate-400">Medio de Pago</label>
                <select 
                  value={editSaleModal.paymentMethod} 
                  onChange={e => setEditSaleModal({ ...editSaleModal, paymentMethod: e.target.value })} 
                  className="w-full p-4 bg-[#040108] border-2 border-purple-500/20 text-white rounded-2xl font-black text-sm uppercase outline-none focus:border-blue-400"
                >
                  <option value="Efectivo" className="bg-[#0b0518] text-white">Efectivo</option>
                  <option value="Débito" className="bg-[#0b0518] text-white">Débito</option>
                  <option value="Crédito" className="bg-[#0b0518] text-white">Crédito</option>
                  <option value="Transferencia" className="bg-[#0b0518] text-white">Transferencia</option>
                  <option value="Mercado Pago" className="bg-[#0b0518] text-white">Mercado Pago</option>
                  <option value="A confirmar" className="bg-[#0b0518] text-white">A confirmar</option>
                </select>
              </div>
              <div>
                <label className="text-[10px] font-black uppercase text-slate-400">Propina ($)</label>
                <input 
                  type="number" 
                  value={editSaleModal.tip} 
                  onChange={e => setEditSaleModal({ ...editSaleModal, tip: e.target.value })} 
                  className="w-full p-4 bg-[#040108] border-2 border-purple-500/20 text-white rounded-2xl font-black text-sm outline-none focus:border-blue-400"
                />
              </div>
              <div>
                <label className="text-[10px] font-black uppercase text-slate-400">Notas / Observaciones</label>
                <textarea 
                  rows={2}
                  value={editSaleModal.notes} 
                  onChange={e => setEditSaleModal({ ...editSaleModal, notes: e.target.value })} 
                  className="w-full p-4 bg-[#040108] border-2 border-purple-500/20 text-white rounded-2xl font-bold text-xs uppercase outline-none focus:border-blue-400 resize-none"
                />
              </div>
            </div>
            <div className="flex gap-3 pt-2">
              <button 
                onClick={() => setEditSaleModal({ isOpen: false, order: null, paymentMethod: 'Efectivo', total: '', tip: '0', notes: '' })} 
                className="flex-1 py-4 bg-[#160829] text-slate-300 hover:bg-[#220c40] rounded-2xl font-black uppercase text-xs transition-all"
              >
                Cancelar
              </button>
              <button 
                onClick={handleSaveEditSale} 
                className="flex-1 py-4 bg-blue-500 hover:bg-blue-400 text-white rounded-2xl font-black uppercase text-xs shadow-md shadow-blue-500/20 transition-all"
              >
                Actualizar Venta
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Session Modal */}
      {editSessionModal.isOpen && editSessionModal.session && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center z-[1100] p-4">
          <div className="bg-[#0b0518] border border-purple-500/40 rounded-[40px] p-8 max-w-lg w-full shadow-2xl space-y-6 text-slate-100">
            <div className="flex items-center justify-between border-b border-purple-500/20 pb-3">
              <div>
                <h3 className="text-2xl font-black uppercase text-white flex items-center gap-2">
                  <Icon name="edit" className="text-purple-400" size={24}/>
                  Editar Turno Archivado
                </h3>
                <div className="text-[11px] font-bold text-slate-400 uppercase mt-0.5">
                  Cerrado el {new Date(editSessionModal.session.closedAt).toLocaleString()}
                </div>
              </div>
              <button 
                onClick={() => setEditSessionModal({ isOpen: false, session: null, totalSales: '', finalCash: '', initialCash: '', totalTips: '', notes: '' })} 
                className="p-1 text-slate-400 hover:text-white"
              >
                <Icon name="close" size={22}/>
              </button>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="text-[10px] font-black uppercase text-slate-400">Ventas Totales ($)</label>
                <input 
                  type="number" 
                  value={editSessionModal.totalSales} 
                  onChange={e => setEditSessionModal({ ...editSessionModal, totalSales: e.target.value })} 
                  className="w-full p-4 bg-[#040108] border-2 border-purple-500/20 text-white rounded-2xl font-black text-sm outline-none focus:border-purple-400"
                />
              </div>
              <div>
                <label className="text-[10px] font-black uppercase text-slate-400">Caja Final ($)</label>
                <input 
                  type="number" 
                  value={editSessionModal.finalCash} 
                  onChange={e => setEditSessionModal({ ...editSessionModal, finalCash: e.target.value })} 
                  className="w-full p-4 bg-[#040108] border-2 border-purple-500/20 text-purple-400 rounded-2xl font-black text-sm outline-none focus:border-purple-400"
                />
              </div>
              <div>
                <label className="text-[10px] font-black uppercase text-slate-400">Caja Inicial ($)</label>
                <input 
                  type="number" 
                  value={editSessionModal.initialCash} 
                  onChange={e => setEditSessionModal({ ...editSessionModal, initialCash: e.target.value })} 
                  className="w-full p-4 bg-[#040108] border-2 border-purple-500/20 text-white rounded-2xl font-black text-sm outline-none focus:border-purple-400"
                />
              </div>
              <div>
                <label className="text-[10px] font-black uppercase text-slate-400">Propinas Totales ($)</label>
                <input 
                  type="number" 
                  value={editSessionModal.totalTips} 
                  onChange={e => setEditSessionModal({ ...editSessionModal, totalTips: e.target.value })} 
                  className="w-full p-4 bg-[#040108] border-2 border-purple-500/20 text-purple-300 rounded-2xl font-black text-sm outline-none focus:border-purple-400"
                />
              </div>
              <div className="col-span-2">
                <label className="text-[10px] font-black uppercase text-slate-400">Notas del Turno</label>
                <textarea 
                  rows={2}
                  value={editSessionModal.notes} 
                  onChange={e => setEditSessionModal({ ...editSessionModal, notes: e.target.value })} 
                  className="w-full p-4 bg-[#040108] border-2 border-purple-500/20 text-white rounded-2xl font-bold text-xs outline-none focus:border-purple-400 resize-none uppercase"
                />
              </div>
            </div>
            <div className="flex gap-3 pt-2">
              <button 
                onClick={() => setEditSessionModal({ isOpen: false, session: null, totalSales: '', finalCash: '', initialCash: '', totalTips: '', notes: '' })} 
                className="flex-1 py-4 bg-[#160829] text-slate-300 hover:bg-[#220c40] rounded-2xl font-black uppercase text-xs transition-all"
              >
                Cancelar
              </button>
              <button 
                onClick={handleSaveEditSession} 
                className="flex-1 py-4 bg-purple-600 hover:bg-purple-500 text-white rounded-2xl font-black uppercase text-xs shadow-md shadow-purple-600/20 transition-all"
              >
                Guardar Cambios
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Adjust Cash Modal */}
      {adjustCashModal.isOpen && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center z-[1100] p-4">
          <div className="bg-[#0b0518] border border-purple-500/40 rounded-[40px] p-8 max-w-md w-full shadow-2xl space-y-6 text-slate-100">
            <div className="flex items-center justify-between border-b border-purple-500/20 pb-3">
              <h3 className="text-2xl font-black uppercase text-white flex items-center gap-2">
                <Icon name="payments" className="text-purple-400" size={24}/>
                Modificar Efectivo en Caja
              </h3>
              <button 
                onClick={() => setAdjustCashModal({ isOpen: false, amount: '' })} 
                className="p-1 text-slate-400 hover:text-white"
              >
                <Icon name="close" size={22}/>
              </button>
            </div>
            <div>
              <label className="text-[10px] font-black uppercase text-slate-400 mb-1 block">Monto en Efectivo Físico ($)</label>
              <input 
                type="number" 
                placeholder="0"
                value={adjustCashModal.amount} 
                onChange={e => setAdjustCashModal({ ...adjustCashModal, amount: e.target.value })} 
                className="w-full p-4 bg-[#040108] border-2 border-purple-500/20 text-purple-400 rounded-2xl font-black text-2xl outline-none focus:border-purple-400 text-center"
              />
              <p className="text-[11px] font-bold text-slate-400 mt-2 text-center uppercase">
                Ajuste el valor si hubo ingresos manuales, gastos de caja o correcciones.
              </p>
            </div>
            <div className="flex gap-3">
              <button 
                onClick={() => setAdjustCashModal({ isOpen: false, amount: '' })} 
                className="flex-1 py-4 bg-[#160829] text-slate-300 hover:bg-[#220c40] rounded-2xl font-black uppercase text-xs transition-all"
              >
                Cancelar
              </button>
              <button 
                onClick={handleSaveAdjustCash} 
                className="flex-1 py-4 bg-purple-600 hover:bg-purple-400 text-slate-950 rounded-2xl font-black uppercase text-xs shadow-md shadow-purple-500/20 transition-all"
              >
                Guardar Monto
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Excel / CSV History Batch Import Modal */}
      <ImportHistoryExcelModal
        isOpen={importExcelModalOpen}
        onClose={() => setImportExcelModalOpen(false)}
        onImportOrders={handleBatchImportOrders}
        onImportSessions={handleBatchImportSessions}
        showMessage={showMessage}
      />

      {/* Menu Batch Import Modal */}
      <ImportMenuModal
        isOpen={isImportMenuModalOpen}
        onClose={() => setIsImportMenuModalOpen(false)}
        onImportMenu={handleBatchImportMenu}
        showMessage={showMessage}
      />

      {/* Stock Batch Import Modal */}
      <ImportStockModal
        isOpen={isImportStockModalOpen}
        onClose={() => setIsImportStockModalOpen(false)}
        onImportStock={handleBatchImportStock}
        showMessage={showMessage}
      />

      {/* WhatsApp Smart Parser Modal */}
      <WhatsAppOrderParserModal
        isOpen={whatsAppParserModalOpen}
        onClose={() => setWhatsAppParserModalOpen(false)}
        menu={menu}
        toppings={DEFAULT_TOPPINGS}
        onApplyOrder={(parsed) => {
          handleApplyVoiceOrder(parsed);
          showMessage("¡Comanda de WhatsApp cargada con éxito!");
        }}
      />

      {/* Customer Objections & Closing Scripts Modal */}
      <CustomerObjectionsModal
        isOpen={customerObjectionsModalOpen}
        onClose={() => setCustomerObjectionsModalOpen(false)}
      />

      {/* Cajera: elimina con alerta persistente. Moza: solicita borrado al administrador. */}
      {deleteOrderModal.isOpen && deleteOrderModal.order && (
        <div className="fixed inset-0 z-[12500] bg-black/90 backdrop-blur-md flex items-center justify-center p-4">
          <div className="max-w-md w-full bg-[#090314] border-2 border-red-500/50 rounded-[34px] p-7 shadow-2xl text-slate-100 space-y-5">
            <div className="text-center">
              <div className="w-14 h-14 mx-auto rounded-2xl bg-red-950/70 border border-red-500/40 flex items-center justify-center text-red-300">
                <Icon name="delete_forever" size={28}/>
              </div>
              <h3 className="mt-3 text-xl font-black uppercase text-white">
                {currentUser.role === 'cajero' ? 'Eliminar Pedido' : 'Solicitar Borrado'} #{deleteOrderModal.order.id}
              </h3>
              <p className="mt-1 text-xs font-bold text-slate-400">
                {currentUser.role === 'cajero'
                  ? 'El pedido se eliminará al confirmar. Quedará una notificación y un registro permanente en Auditoría para el administrador.'
                  : 'El pedido NO se borra ahora. Queda marcado para que el administrador lo revise y lo elimine al cierre/conteo de caja.'}
              </p>
            </div>

            {deleteOrderModal.error && (
              <div className="p-3 rounded-xl bg-red-950/70 border border-red-500/40 text-red-200 text-xs font-black text-center">
                {deleteOrderModal.error}
              </div>
            )}

            <form onSubmit={(e) => { e.preventDefault(); confirmDeleteOrder(); }} className="space-y-4">
              <div>
                <label className="block text-[10px] font-black uppercase text-slate-400 mb-2">
                  Nota opcional
                </label>
                <textarea
                  value={deleteOrderModal.note}
                  onChange={e => setDeleteOrderModal(prev => ({ ...prev, note: e.target.value, error: '' }))}
                  placeholder="Ej.: pedido duplicado, cliente canceló, error de carga..."
                  className="w-full min-h-[88px] p-3 bg-[#040108] border border-slate-700 focus:border-red-400 rounded-2xl text-sm text-white outline-none resize-none"
                />
              </div>
              {currentUser.role !== 'cajero' && (
                <div>
                  <label className="block text-center text-[10px] font-black uppercase text-red-300 mb-2">
                    Para enviar la solicitud escribí aceptado
                  </label>
                  <input
                    type="password"
                    autoFocus
                    value={deleteOrderModal.password}
                    onChange={e => setDeleteOrderModal(prev => ({ ...prev, password: e.target.value, error: '' }))}
                    placeholder="••••••••"
                    className="w-full p-4 bg-[#040108] border-2 border-red-500/30 focus:border-red-400 rounded-2xl text-base font-black text-center text-white outline-none"
                    required
                  />
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setDeleteOrderModal({ isOpen: false, order: null, password: '', note: '', error: '' })}
                  className="py-3.5 rounded-2xl bg-[#160829] border border-purple-500/20 text-slate-300 font-black uppercase text-xs"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="py-3.5 rounded-2xl bg-red-600 hover:bg-red-500 text-white font-black uppercase text-xs shadow-lg shadow-red-950/40"
                >
                  {currentUser.role === 'cajero' ? 'Eliminar' : 'Enviar solicitud'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Supervisor / Admin Authorization Override Modal */}
      {adminAuthModal.isOpen && (
        <div className="fixed inset-0 z-[12000] bg-black/85 backdrop-blur-md flex items-center justify-center p-4">
          <div className="relative max-w-md w-full bg-[#090314] border-2 border-purple-500/50 rounded-[36px] p-8 shadow-2xl shadow-purple-950/90 space-y-5 text-slate-100 text-center animate-in zoom-in-95">
            <div className="w-16 h-16 rounded-3xl bg-purple-950/80 border-2 border-purple-500/40 text-purple-300 flex items-center justify-center mx-auto shadow-lg shadow-purple-950/50">
              <Icon name="shield" size={32} />
            </div>

            <div className="space-y-1.5">
              <h3 className="text-xl font-black uppercase tracking-tight text-white">
                Autorización de Supervisor
              </h3>
              <p className="text-xs font-bold text-slate-300">
                La acción (<strong className="text-purple-300">{adminAuthModal.actionName}</strong>) está restringida y requiere la clave del <strong>Administrador / Dueño</strong>.
              </p>
            </div>

            {adminAuthError && (
              <div className="p-3 bg-red-950/80 border border-red-500/50 rounded-2xl text-xs font-black text-red-200 uppercase tracking-wider">
                {adminAuthError}
              </div>
            )}

            <form onSubmit={(e) => {
              e.preventDefault();
              if (adminAuthPassword === 'admin' || adminAuthPassword === 'admin123' || adminAuthPassword === '1234') {
                const cb = adminAuthModal.onSuccess;
                setAdminAuthModal({ isOpen: false, actionName: '', onSuccess: null });
                setAdminAuthPassword('');
                setAdminAuthError('');
                if (cb) cb();
                showMessage("Acción autorizada por Administrador", "success");
              } else {
                setAdminAuthError("Clave de Administrador incorrecta");
              }
            }} className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-[11px] font-black uppercase text-purple-300 flex items-center justify-center gap-1.5">
                  <Icon name="lock" size={10} className="text-purple-400" /> Clave de Administrador
                </label>
                <input
                  type="password"
                  autoFocus
                  placeholder="••••••••"
                  value={adminAuthPassword}
                  onChange={e => setAdminAuthPassword(e.target.value)}
                  style={{ textAlign: 'center' }}
                  className="w-full p-4 bg-[#040108] border-2 border-purple-500/40 focus:border-purple-400 rounded-2xl text-base font-black text-center text-white outline-none tracking-widest"
                  required
                />
              </div>

              <div className="grid grid-cols-2 gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setAdminAuthModal({ isOpen: false, actionName: '', onSuccess: null })}
                  className="py-3.5 bg-[#160829] hover:bg-[#220c40] text-purple-300 border border-purple-500/30 rounded-2xl font-black uppercase text-xs transition-all cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="py-3.5 bg-purple-600 hover:bg-purple-500 text-slate-950 rounded-2xl font-black uppercase text-xs shadow-lg shadow-purple-600/30 transition-all cursor-pointer"
                >
                  Autorizar
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
