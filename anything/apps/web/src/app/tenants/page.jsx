"use client";

import { useCallback, useMemo, useState, useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import useUser from "@/utils/useUser";
import { useStaffProfile } from "@/hooks/useStaffProfile";
import AppHeader from "@/components/Shell/AppHeader";
import Sidebar from "@/components/Shell/Sidebar";
import MobileMenu from "@/components/Shell/MobileMenu";
import TenantsSidebar from "@/components/Shell/TenantsSidebar";
import AccessDenied from "@/components/Shell/AccessDenied";
import { Search, X } from "lucide-react";
import {
  useTenants,
  buildTenantsQueryKey,
  fetchTenants,
  useTenantDetail,
  useCreateTenant,
  useUpdateTenant,
  useTenantLeases,
  useVacantUnits,
  useCreateLease,
  useCreateTenantWithLease,
  useUpdateLease,
  useArchiveTenant,
  useReactivateTenant,
  useDeleteTenant,
  useOpenTenantLease,
  useLeaseFlags,
} from "@/hooks/useTenants";
import { TenantDetails } from "@/components/Tenants/TenantDetails";
import { TenantReadOnlyView } from "@/components/Tenants/TenantReadOnlyView";
import TerminationModal from "@/components/Tenants/TerminationModal";
import { LeaseDepositDialog } from "@/components/Tenants/LeaseDepositPanel";
import { useLeaseOptions } from "@/hooks/useLeaseOptions";
import { useTenantFormHandlers } from "@/hooks/useTenantFormHandlers";
import {
  param,
  useDebouncedUrlText,
  useUrlState,
} from "@/hooks/useUrlState";
import { tenantSidebarPatch } from "@/utils/tenantSidebar";
import {
  INITIAL_TENANT,
  INITIAL_LEASE,
  isDepositReduction,
  REOPEN_DEPOSIT_NOTE,
} from "@/utils/tenantConstants";
import { fetchJson } from "@/utils/api";

const ALL_VALUE = "all";

// Page state kept in the URL, so a refresh restores it.
const URL_SCHEMA = {
  landlord: param.int(null, { min: 1, allow: [ALL_VALUE] }),
  property: param.int(null, { min: 1, allow: [ALL_VALUE] }),
  tenant: param.int(null, { min: 1 }),
  q: param.string(""),
  archived: param.bool(false),
  flagged: param.bool(false),
  // Statement dates. TenantReadOnlyView reads and sets them; they are listed
  // here so this page can clear them when the tenant changes.
  from: param.date(),
  to: param.date(),
  // ?new=1 opens the New Tenant form (dashboard link).
  new: param.bool(false),
};

const CLEAR_TENANT = {
  tenant: undefined,
  from: undefined,
  to: undefined,
  new: undefined,
};

function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel,
  onConfirm,
  onCancel,
  loading,
}) {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/40" onClick={onCancel} />
      <div className="relative w-full max-w-md rounded-2xl bg-white border border-gray-100 shadow-xl p-5">
        <div className="text-lg font-semibold text-slate-800">{title}</div>
        <div className="mt-2 text-sm text-slate-600">{message}</div>
        <div className="mt-4 flex items-center justify-end gap-2">
          <button
            onClick={onCancel}
            disabled={loading}
            className="px-4 py-2 rounded-lg border border-gray-200 hover:bg-gray-50 disabled:opacity-50"
          >
            No
          </button>
          <button
            onClick={onConfirm}
            disabled={loading}
            className="px-4 py-2 rounded-lg bg-[#0B1F3A] text-white hover:bg-[#08172c] disabled:opacity-50"
          >
            {confirmLabel || "Yes"}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function TenantsPage() {
  const { data: user, loading: userLoading } = useUser();
  const staffQuery = useStaffProfile(!userLoading && !!user);
  const queryClient = useQueryClient();

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [urlState, setUrlState, { invalid: invalidParams }] =
    useUrlState(URL_SCHEMA);
  const {
    landlord: selectedLandlordId,
    property: selectedPropertyId,
    tenant: selectedTenantId,
    archived: showArchived,
    flagged: showFlaggedOnly,
  } = urlState;

  const [search, setSearch, resetSearch] = useDebouncedUrlText(
    urlState.q,
    (q) => setUrlState({ q }),
  );

  const setShowArchived = useCallback(
    (archived) => setUrlState({ archived }),
    [setUrlState],
  );
  const setShowFlaggedOnly = useCallback(
    (flagged) => setUrlState({ flagged }),
    [setUrlState],
  );

  // Changing tenant adds a history entry, so Back returns to the previous
  // one. The statement dates belong to a tenant, so they go with it.
  const setSelectedTenantId = useCallback(
    (id) => {
      if (id && Number(id) === selectedTenantId) return;
      setUrlState(
        id
          ? { ...CLEAR_TENANT, tenant: Number(id) }
          : { ...CLEAR_TENANT, new: urlState.new },
        { push: true },
      );
    },
    [setUrlState, selectedTenantId, urlState.new],
  );

  const [isCreating, setIsCreating] = useState(false);
  const [isEditing, setIsEditing] = useState(false);

  const [deepLinkNewTenantHandled, setDeepLinkNewTenantHandled] =
    useState(false);

  const [tenantForm, setTenantForm] = useState(INITIAL_TENANT);
  const [leaseForm, setLeaseForm] = useState(INITIAL_LEASE);

  const [actionError, setActionError] = useState(null);
  const [actionSuccess, setActionSuccess] = useState(false);

  const [confirmState, setConfirmState] = useState({
    open: false,
    title: "",
    message: "",
    confirmLabel: "Yes",
    action: null,
  });

  const [showTerminationModal, setShowTerminationModal] = useState(false);
  const [showDepositDialog, setShowDepositDialog] = useState(false);

  /* ========== GLOBAL SEARCH ========== */
  const [globalSearch, setGlobalSearch] = useState("");
  const [debouncedGlobalSearch, setDebouncedGlobalSearch] = useState("");
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  const globalSearchRef = useRef(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedGlobalSearch(globalSearch.trim());
    }, 300);
    return () => clearTimeout(timer);
  }, [globalSearch]);

  const globalSearchQuery = useQuery({
    queryKey: ["tenants", "global-search", debouncedGlobalSearch],
    queryFn: async () => {
      return fetchTenants({
        search: debouncedGlobalSearch,
        landlordId: null,
        propertyId: null,
        includeArchived: true,
      });
    },
    enabled: !!debouncedGlobalSearch && debouncedGlobalSearch.length >= 2,
    placeholderData: (prev) => prev,
  });

  const globalSearchResults =
    debouncedGlobalSearch.length >= 2 ? globalSearchQuery.data || [] : [];

  useEffect(() => {
    if (!globalSearchOpen) return;
    const handleClickOutside = (e) => {
      if (
        globalSearchRef.current &&
        !globalSearchRef.current.contains(e.target)
      ) {
        setGlobalSearchOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [globalSearchOpen]);

  const onSelectGlobalTenant = useCallback((tenant) => {
    setSelectedTenantId(tenant.id);
    setIsCreating(false);
    setIsEditing(false);
    setActionError(null);
    setActionSuccess(false);
    setGlobalSearch("");
    setGlobalSearchOpen(false);
  }, [setSelectedTenantId]);

  const canManageTenants = staffQuery.data?.permissions?.tenants === true;
  // Only admins create live leases outside the new-tenant flow (assign a unit
  // on edit, Open Lease). Non-admins' new tenants go to approval instead.
  const isAdmin = staffQuery.data?.role_name === "Admin";

  const landlordIdFilter =
    selectedLandlordId && String(selectedLandlordId) !== ALL_VALUE
      ? selectedLandlordId
      : null;

  const propertyIdFilter =
    selectedPropertyId && String(selectedPropertyId) !== ALL_VALUE
      ? selectedPropertyId
      : null;

  const tenantsQuery = useTenants(
    "",
    { landlordId: landlordIdFilter, propertyId: propertyIdFilter },
    {
      enabled:
        !userLoading &&
        !!user &&
        canManageTenants &&
        !!selectedLandlordId &&
        !!selectedPropertyId,
      includeArchived: showArchived === true,
    },
  );

  const tenantDetailQuery = useTenantDetail(
    selectedTenantId,
    canManageTenants && !!selectedTenantId,
  );

  const leasesQuery = useTenantLeases(selectedTenantId, canManageTenants);
  const leases = leasesQuery.data || [];

  const activeLease = useMemo(() => {
    const active = leases.find((l) => l.status === "active");
    return active || null;
  }, [leases]);

  const latestLease = useMemo(() => {
    return leases?.[0] || null;
  }, [leases]);

  // A tenant can hold more than one active lease (different units); each has
  // its own deposit.
  const activeLeases = useMemo(
    () => leases.filter((l) => l.status === "active"),
    [leases],
  );

  const canOpenLease =
    !activeLease && !!latestLease && latestLease.status === "ended";

  const includeUnitId = activeLease?.unit_id || null;

  const vacantUnitsQuery = useVacantUnits(
    { includeUnitId },
    canManageTenants && (isCreating || !!selectedTenantId),
  );

  const createTenantMutation = useCreateTenant();
  const updateTenantMutation = useUpdateTenant();
  const createLeaseMutation = useCreateLease();
  const createTenantWithLeaseMutation = useCreateTenantWithLease();
  const updateLeaseMutation = useUpdateLease();

  const archiveTenantMutation = useArchiveTenant();
  const reactivateTenantMutation = useReactivateTenant();
  const openLeaseMutation = useOpenTenantLease();
  const deleteTenantMutation = useDeleteTenant();

  const leaseFlagsQuery = useLeaseFlags(
    !userLoading && !!user && canManageTenants,
  );
  const flaggedTenantIds = useMemo(() => {
    const flags = leaseFlagsQuery.data || [];
    return new Set(flags.map((f) => Number(f.tenant_id)));
  }, [leaseFlagsQuery.data]);

  const tenants = tenantsQuery.data || [];
  const selectedTenant = tenantDetailQuery.data || null;
  const vacantUnits = vacantUnitsQuery.data || [];

  const isLoading = userLoading || staffQuery.isLoading;

  /* ========== LOOKUPS ========== */
  const landlordLookupQuery = useQuery({
    queryKey: ["lookups", "landlords"],
    queryFn: async () => {
      const data = await fetchJson(`/api/lookups/landlords`);
      return data.landlords || [];
    },
    enabled: !userLoading && !!user && !!staffQuery.data,
  });

  const landlords = landlordLookupQuery.data || [];

  const landlordOptions = useMemo(() => {
    const list = landlords.map((l) => {
      const label = `${l.title ? `${l.title} ` : ""}${l.full_name}`;
      return { id: l.id, label, phone: l.phone || "" };
    });
    list.sort((a, b) => String(a.label).localeCompare(String(b.label)));
    return [{ id: ALL_VALUE, label: "All landlords" }, ...list];
  }, [landlords]);

  const landlordOptionsForForm = useMemo(() => {
    return landlordOptions.filter((o) => String(o.id) !== ALL_VALUE);
  }, [landlordOptions]);

  const landlordPropertiesQuery = useQuery({
    queryKey: ["tenants", "properties", selectedLandlordId],
    queryFn: async () => {
      if (!selectedLandlordId) return [];
      if (String(selectedLandlordId) === ALL_VALUE) {
        const data = await fetchJson(`/api/tenants/properties`);
        return data.properties || [];
      }
      const data = await fetchJson(
        `/api/tenants/landlord-properties/${selectedLandlordId}`,
      );
      return data.properties || [];
    },
    enabled: !userLoading && !!user && canManageTenants && !!selectedLandlordId,
  });

  const propertiesForLandlord = landlordPropertiesQuery.data || [];

  const propertiesSorted = useMemo(() => {
    const list = [...propertiesForLandlord];
    list.sort((a, b) =>
      String(a.property_name || "").localeCompare(
        String(b.property_name || ""),
      ),
    );
    return list;
  }, [propertiesForLandlord]);

  /* Build property options for sidebar: "All properties" + sorted list */
  const sidebarPropertyOptions = useMemo(() => {
    const allOption = {
      id: ALL_VALUE,
      property_name: "All properties",
      address: "",
    };
    return [allOption, ...propertiesSorted];
  }, [propertiesSorted]);

  const isAllLandlordsSelected =
    !!selectedLandlordId && String(selectedLandlordId) === ALL_VALUE;

  const defaultLandlordIdForNewLease =
    selectedLandlordId && String(selectedLandlordId) !== ALL_VALUE
      ? selectedLandlordId
      : null;

  const defaultPropertyIdForNewLease =
    selectedPropertyId && String(selectedPropertyId) !== ALL_VALUE
      ? selectedPropertyId
      : null;

  // Fetch all properties for the landlord selected in the lease form
  const leaseFormLandlordId = leaseForm.landlord_id
    ? Number(leaseForm.landlord_id)
    : null;
  const landlordPropertiesForFormQuery = useQuery({
    queryKey: ["landlords", leaseFormLandlordId, "properties-for-form"],
    queryFn: async () => {
      const data = await fetchJson(
        `/api/landlords/${leaseFormLandlordId}/properties`,
      );
      return data.properties || [];
    },
    enabled: !!leaseFormLandlordId && (isCreating || isEditing),
  });

  const landlordPropertiesForForm = landlordPropertiesForFormQuery.data || [];

  const { propertyOptions, unitOptions } = useLeaseOptions(
    vacantUnits,
    leaseForm.landlord_id,
    leaseForm.property_id,
    landlordPropertiesForForm,
  );

  const submittedNotice = createTenantWithLeaseMutation.data?.pending
    ? "Submitted for approval. The tenant will appear once an admin approves it."
    : null;

  const saveWarning =
    createTenantWithLeaseMutation.data?.warning ||
    (createTenantWithLeaseMutation.data?.invoiceInsertedCount === 0
      ? "Invoices were not generated for this lease yet."
      : null);

  const {
    onStartCreate,
    onStartEdit,
    onSaveTenant,
    onLandlordChange,
    onPropertyChange,
    onUnitChange,
    onCancel,
  } = useTenantFormHandlers({
    selectedTenant,
    leases,
    setIsCreating,
    setIsEditing,
    setSelectedTenantId,
    setTenantForm,
    setLeaseForm,
    createTenantWithLeaseMutation,
    updateTenantMutation,
    // Lease edits and creation are admin-only (PUT/POST /api/leases).
    updateLeaseMutation: isAdmin ? updateLeaseMutation : null,
    createLeaseMutation: isAdmin ? createLeaseMutation : null,
    tenantForm,
    leaseForm,
    isCreating,
    isEditing,
    selectedTenantId,
    unitOptions,
    defaultLandlordId: defaultLandlordIdForNewLease,
    defaultPropertyId: defaultPropertyIdForNewLease,
  });

  useEffect(() => {
    if (deepLinkNewTenantHandled) return;
    if (typeof window === "undefined") return;
    if (userLoading) return;
    if (!user) return;
    if (!canManageTenants) return;

    const sp = new URLSearchParams(window.location.search);
    const shouldOpen = (sp.get("new") || "").trim() === "1";
    if (shouldOpen) {
      onStartCreate();
      setDeepLinkNewTenantHandled(true);
    }
  }, [
    deepLinkNewTenantHandled,
    userLoading,
    user,
    canManageTenants,
    onStartCreate,
  ]);

  const onSelectTenant = useCallback(
    (t) => {
      setSelectedTenantId(t.id);
      setIsCreating(false);
      setIsEditing(false);
      setActionError(null);
      setActionSuccess(false);
    },
    [setSelectedTenantId],
  );

  const prefetchTenantsForProperty = useCallback(
    (propertyIdToPrefetch) => {
      if (!selectedLandlordId) return;

      const landlordKey = selectedLandlordId;
      const propertyKey = propertyIdToPrefetch;

      if (!landlordKey || !propertyKey) return;

      const landlordIdForPrefetch =
        String(landlordKey) === ALL_VALUE ? null : landlordKey;

      const propertyIdForPrefetch =
        String(propertyKey) === ALL_VALUE ? null : propertyKey;

      const key = buildTenantsQueryKey({
        search: "",
        landlordId: landlordIdForPrefetch,
        propertyId: propertyIdForPrefetch,
        includeArchived: showArchived === true,
      });

      queryClient.prefetchQuery({
        queryKey: key,
        queryFn: async () =>
          fetchTenants({
            search: "",
            landlordId: landlordIdForPrefetch,
            propertyId: propertyIdForPrefetch,
            includeArchived: showArchived === true,
          }),
      });
    },
    [queryClient, selectedLandlordId, showArchived],
  );

  const onSelectLandlord = useCallback((landlordId) => {
    setUrlState({
      ...CLEAR_TENANT,
      landlord: landlordId,
      property: undefined,
      q: undefined,
      archived: undefined,
      flagged: undefined,
    });
    resetSearch();
    setIsCreating(false);
    setIsEditing(false);
    setTenantForm(INITIAL_TENANT);
    setLeaseForm(INITIAL_LEASE);
    setActionError(null);
    setActionSuccess(false);
  }, [setUrlState, resetSearch]);

  const onSelectProperty = useCallback((propertyId) => {
    setUrlState({
      ...CLEAR_TENANT,
      property: propertyId,
      q: undefined,
      archived: undefined,
    });
    resetSearch();
    setIsCreating(false);
    setIsEditing(false);
    setActionError(null);
    setActionSuccess(false);
  }, [setUrlState, resetSearch]);

  const closeConfirm = useCallback(() => {
    setConfirmState({
      open: false,
      title: "",
      message: "",
      confirmLabel: "Yes",
      action: null,
    });
  }, []);

  const openConfirm = useCallback(
    ({ title, message, confirmLabel, action }) => {
      setConfirmState({
        open: true,
        title,
        message,
        confirmLabel: confirmLabel || "Yes",
        action,
      });
    },
    [],
  );

  const runAction = useCallback(async () => {
    if (!confirmState.action) return;
    setActionError(null);
    setActionSuccess(false);
    confirmState.action();
  }, [confirmState.action]);

  const markSuccess = useCallback(() => {
    setActionSuccess(true);
    window.setTimeout(() => setActionSuccess(false), 2500);
  }, []);

  const onArchiveTenant = useCallback(() => {
    if (!selectedTenantId) return;
    openConfirm({
      title: "Are you sure?",
      message:
        "Archive this tenant? This will end the active lease (if any) and make the unit vacant. You can activate later.",
      confirmLabel: "Yes",
      action: () => {
        archiveTenantMutation.mutate(selectedTenantId, {
          onSuccess: () => {
            setShowArchived(true);
            closeConfirm();
            markSuccess();
          },
          onError: (e) => {
            console.error(e);
            closeConfirm();
            setActionError("Could not archive tenant.");
          },
        });
      },
    });
  }, [
    selectedTenantId,
    archiveTenantMutation,
    setShowArchived,
    openConfirm,
    closeConfirm,
    markSuccess,
  ]);

  const onActivateTenant = useCallback(() => {
    if (!selectedTenantId) return;
    openConfirm({
      title: "Are you sure?",
      message:
        `Activate this tenant? Billing will resume from the first day of next month. ${REOPEN_DEPOSIT_NOTE}`,
      confirmLabel: "Yes",
      action: () => {
        reactivateTenantMutation.mutate(selectedTenantId, {
          onSuccess: () => {
            closeConfirm();
            markSuccess();
          },
          onError: (e) => {
            console.error(e);
            closeConfirm();
            setActionError("Could not activate tenant.");
          },
        });
      },
    });
  }, [
    selectedTenantId,
    reactivateTenantMutation,
    openConfirm,
    closeConfirm,
    markSuccess,
  ]);

  const onEndLease = useCallback(() => {
    if (!selectedTenantId || !activeLease) return;
    setShowTerminationModal(true);
  }, [selectedTenantId, activeLease]);

  const onOpenLease = useCallback(() => {
    if (!selectedTenantId) return;
    openConfirm({
      title: "Are you sure?",
      message:
        `Open a new lease for this tenant starting from the first day of next month? ${REOPEN_DEPOSIT_NOTE}`,
      confirmLabel: "Yes",
      action: () => {
        openLeaseMutation.mutate(selectedTenantId, {
          onSuccess: () => {
            closeConfirm();
            markSuccess();
          },
          onError: (e) => {
            console.error(e);
            closeConfirm();
            setActionError(
              "Could not open lease. The previous unit may not be available anymore.",
            );
          },
        });
      },
    });
  }, [
    selectedTenantId,
    openLeaseMutation,
    openConfirm,
    closeConfirm,
    markSuccess,
  ]);

  const onDeleteTenant = useCallback(() => {
    if (!selectedTenantId) return;
    openConfirm({
      title: "Are you sure?",
      message:
        "Delete this tenant and all tenant data (leases, invoices, payments, etc.)? This cannot be undone.",
      confirmLabel: "Yes",
      action: () => {
        deleteTenantMutation.mutate(selectedTenantId, {
          onSuccess: () => {
            // Replace, so Back does not return to a deleted tenant.
            setUrlState(CLEAR_TENANT);
            setIsCreating(false);
            setIsEditing(false);
            closeConfirm();
            markSuccess();
          },
          onError: (e) => {
            console.error(e);
            closeConfirm();
            setActionError("Could not delete tenant.");
          },
        });
      },
    });
  }, [
    selectedTenantId,
    deleteTenantMutation,
    setUrlState,
    openConfirm,
    closeConfirm,
    markSuccess,
  ]);

  // Back / Forward can change the tenant while a form or dialog is open.
  // Close them, so one tenant's details can't be saved against another.
  const previousTenantIdRef = useRef(selectedTenantId);
  useEffect(() => {
    if (previousTenantIdRef.current === selectedTenantId) return;
    previousTenantIdRef.current = selectedTenantId;
    setIsEditing(false);
    if (selectedTenantId) setIsCreating(false);
    setShowTerminationModal(false);
    setShowDepositDialog(false);
    closeConfirm();
  }, [selectedTenantId, closeConfirm]);

  // A tenant id in the URL that is malformed or doesn't exist: drop it and
  // show the normal empty state. (A failed request is not "doesn't exist".)
  const tenantParamIsBad =
    invalidParams.includes("tenant") ||
    (!!selectedTenantId &&
      tenantDetailQuery.isSuccess &&
      !tenantDetailQuery.data);
  useEffect(() => {
    if (tenantParamIsBad) {
      setUrlState({ tenant: undefined, from: undefined, to: undefined });
    }
  }, [tenantParamIsBad, setUrlState]);

  // Make the sidebar show a tenant opened from a link (/tenants?tenant=425)
  // or from the global search with nothing chosen in the sidebar.
  const linkedTenantIdRef = useRef(selectedTenantId);
  useEffect(() => {
    if (!selectedTenantId || !selectedTenant || !leasesQuery.data) return;

    // Only once for the tenant the page was opened on, so the "Show
    // archived" box can still be unticked afterwards.
    const isLinkedTenant = linkedTenantIdRef.current === selectedTenantId;
    linkedTenantIdRef.current = null;
    const nothingChosen = !selectedLandlordId && !selectedPropertyId;
    if (!isLinkedTenant && !nothingChosen) return;

    const patch = tenantSidebarPatch({
      tenant: selectedTenant,
      leases: leasesQuery.data,
      landlord: selectedLandlordId,
      property: selectedPropertyId,
      archived: showArchived,
    });
    if (Object.keys(patch).length > 0) setUrlState(patch);
  }, [
    selectedTenantId,
    selectedTenant,
    leasesQuery.data,
    selectedLandlordId,
    selectedPropertyId,
    showArchived,
    setUrlState,
  ]);

  /* ========== RENDER ========== */

  if (isLoading) {
    return (
      <div className="min-h-screen bg-slate-200 flex items-center justify-center">
        <p className="text-slate-600">Loading...</p>
      </div>
    );
  }

  if (!user) {
    if (typeof window !== "undefined") window.location.href = "/account/signin";
    return null;
  }

  if (!staffQuery.data) {
    if (typeof window !== "undefined") window.location.href = "/no-access";
    return null;
  }

  if (!canManageTenants) {
    return (
      <AccessDenied
        title="Tenants"
        message="You don't have access to manage tenants."
      />
    );
  }

  const tenantError =
    createTenantMutation.error ||
    updateTenantMutation.error ||
    createTenantWithLeaseMutation.error ||
    updateLeaseMutation.error;

  const isSavingTenant =
    createTenantMutation.isPending ||
    updateTenantMutation.isPending ||
    createTenantWithLeaseMutation.isPending ||
    updateLeaseMutation.isPending;

  const canSaveTenantWhenCreating =
    !!tenantForm.full_name &&
    !!tenantForm.phone &&
    !!leaseForm.landlord_id &&
    !!leaseForm.property_id &&
    !!leaseForm.unit_id &&
    !!leaseForm.start_date &&
    !!leaseForm.monthly_rent;

  // Creating always shows the lease section; editing shows it to admins only.
  const showLeaseSection = isCreating || (isEditing && isAdmin);

  // Lease fields only count when the lease section is on screen.
  const canSaveTenantWhenEditing =
    !!tenantForm.full_name &&
    !!tenantForm.phone &&
    (!showLeaseSection ||
      (!!leaseForm.landlord_id &&
        !!leaseForm.property_id &&
        !!leaseForm.unit_id &&
        !!leaseForm.start_date &&
        !!leaseForm.monthly_rent &&
        !isDepositReduction(leaseForm)));

  const isReadOnly = !isCreating && !isEditing && !!selectedTenant;
  const isArchivedTenant = selectedTenant?.status === "archived";
  const canEndLease = !!activeLease && activeLease.status === "active";

  const detailTitle = isCreating
    ? "New Tenant"
    : isEditing
      ? "Edit tenant"
      : selectedTenant
        ? selectedTenant.full_name
        : "Select a tenant";

  const endedSuffix =
    !canEndLease && latestLease?.status === "ended" ? " • Ended" : "";
  const archivedSuffix = isArchivedTenant ? " • Archived" : "";

  const detailSubtitle = isReadOnly
    ? `${selectedTenant?.phone || ""}${archivedSuffix}${endedSuffix}`
    : "Manage tenant profile and leases";

  const isConfirmLoading =
    archiveTenantMutation.isPending ||
    reactivateTenantMutation.isPending ||
    openLeaseMutation.isPending ||
    deleteTenantMutation.isPending;

  return (
    <div className="min-h-screen bg-slate-200 font-inter">
      <AppHeader
        title="Tenants"
        onMenuToggle={() => setMobileMenuOpen(true)}
        active="tenants"
      />
      <MobileMenu
        isOpen={mobileMenuOpen}
        onClose={() => setMobileMenuOpen(false)}
        active="tenants"
      />
      <Sidebar active="tenants">
        <TenantsSidebar
          landlordOptions={landlordOptions}
          selectedLandlordId={selectedLandlordId}
          onSelectLandlord={onSelectLandlord}
          landlordsLoading={landlordLookupQuery.isLoading}
          properties={sidebarPropertyOptions}
          selectedPropertyId={selectedPropertyId}
          onSelectProperty={onSelectProperty}
          propertiesLoading={landlordPropertiesQuery.isLoading}
          isAllLandlordsSelected={isAllLandlordsSelected}
          tenants={tenants}
          search={search}
          onSearchChange={setSearch}
          selectedTenantId={selectedTenantId}
          onSelectTenant={onSelectTenant}
          onStartCreate={onStartCreate}
          tenantsLoading={tenantsQuery.isLoading}
          showArchived={showArchived}
          onToggleShowArchived={setShowArchived}
          flaggedTenantIds={flaggedTenantIds}
          // The checkbox is hidden when nothing is flagged, so ?flagged=1
          // must not filter then: there would be no way to turn it off.
          showFlaggedOnly={showFlaggedOnly && flaggedTenantIds.size > 0}
          onToggleShowFlaggedOnly={setShowFlaggedOnly}
          onPrefetchProperty={prefetchTenantsForProperty}
        />
      </Sidebar>

      <ConfirmDialog
        open={confirmState.open}
        title={confirmState.title}
        message={confirmState.message}
        confirmLabel={confirmState.confirmLabel}
        onConfirm={runAction}
        onCancel={closeConfirm}
        loading={isConfirmLoading}
      />

      <main className="pt-32 md:pl-56">
        <div className="max-w-[90%] mx-auto p-4 md:p-6">
          {/* Global Search */}
          <div className="mb-4 relative" ref={globalSearchRef}>
            <div className="flex items-center gap-2 px-4 py-3 rounded-xl bg-white shadow-sm border border-gray-100">
              <Search className="w-5 h-5 text-slate-400 flex-shrink-0" />
              <input
                type="text"
                value={globalSearch}
                onChange={(e) => {
                  setGlobalSearch(e.target.value);
                  setGlobalSearchOpen(true);
                }}
                onFocus={() => {
                  if (globalSearch.trim().length >= 2)
                    setGlobalSearchOpen(true);
                }}
                placeholder="Search all tenants by name, phone or email…"
                className="w-full bg-transparent outline-none text-sm text-slate-800 placeholder-slate-400"
              />
              {globalSearch ? (
                <button
                  onClick={() => {
                    setGlobalSearch("");
                    setGlobalSearchOpen(false);
                  }}
                >
                  <X className="w-4 h-4 text-slate-400 hover:text-slate-600" />
                </button>
              ) : null}
            </div>

            {globalSearchOpen && debouncedGlobalSearch.length >= 2 ? (
              <div className="absolute left-0 right-0 top-full mt-1 z-40 bg-white rounded-xl shadow-lg border border-gray-100 max-h-[360px] overflow-auto">
                {globalSearchQuery.isLoading ? (
                  <div className="px-4 py-3 text-sm text-slate-500">
                    Searching…
                  </div>
                ) : globalSearchResults.length === 0 ? (
                  <div className="px-4 py-3 text-sm text-slate-500">
                    No tenants found
                  </div>
                ) : (
                  globalSearchResults.map((t) => {
                    const statusText = (t.status || "active").toLowerCase();
                    const leaseText = (t.lease_status || "").toLowerCase();
                    const badge =
                      statusText === "archived"
                        ? "archived"
                        : leaseText === "ended"
                          ? "ended"
                          : "active";
                    const badgeColor =
                      badge === "active"
                        ? "bg-emerald-100 text-emerald-700"
                        : "bg-amber-100 text-amber-700";

                    return (
                      <button
                        key={t.id}
                        onClick={() => onSelectGlobalTenant(t)}
                        className="w-full text-left px-4 py-3 hover:bg-slate-50 border-b border-gray-50 last:border-b-0 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-slate-800 truncate">
                            {t.title ? `${t.title} ` : ""}
                            {t.full_name}
                          </div>
                          <div className="text-xs text-slate-500 truncate">
                            {t.phone}
                            {t.email ? ` • ${t.email}` : ""}
                          </div>
                        </div>
                        <span
                          className={`text-xs px-2 py-0.5 rounded-full flex-shrink-0 ${badgeColor}`}
                        >
                          {badge}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            ) : null}
          </div>

          <div className="space-y-2">
            <TenantDetails
              isCreating={isCreating}
              isEditing={isEditing}
              tenantForm={tenantForm}
              leaseForm={leaseForm}
              onTenantFormChange={setTenantForm}
              onLeaseFormChange={setLeaseForm}
              onLandlordChange={onLandlordChange}
              onPropertyChange={onPropertyChange}
              onUnitChange={onUnitChange}
              landlordOptions={landlordOptionsForForm}
              propertyOptions={propertyOptions}
              unitOptions={unitOptions}
              onSave={onSaveTenant}
              onCancel={onCancel}
              isSaving={isSavingTenant}
              error={tenantError}
              canSave={
                isCreating
                  ? canSaveTenantWhenCreating
                  : isEditing
                    ? canSaveTenantWhenEditing
                    : true
              }
              detailTitle={detailTitle}
              detailSubtitle={detailSubtitle}
              onStartEdit={onStartEdit}
              showEditButton={!isCreating && !isEditing && selectedTenant}
              selectedTenantId={selectedTenantId}
              isArchived={isArchivedTenant}
              canEndLease={canEndLease}
              canOpenLease={canOpenLease}
              canCreateLease={isAdmin}
              isAdmin={isAdmin}
              showLeaseSection={showLeaseSection}
              onArchive={onArchiveTenant}
              onReactivate={onActivateTenant}
              onEndLease={onEndLease}
              canOpenDeposit={activeLeases.length > 0}
              onOpenDeposit={() => setShowDepositDialog(true)}
              onOpenLease={onOpenLease}
              onDelete={onDeleteTenant}
              isArchiving={archiveTenantMutation.isPending}
              isReactivating={reactivateTenantMutation.isPending}
              isEndingLease={false}
              isOpeningLease={openLeaseMutation.isPending}
              isDeleting={deleteTenantMutation.isPending}
              actionError={actionError}
              actionSuccess={actionSuccess}
              saveWarning={saveWarning}
              submittedNotice={submittedNotice}
            />

            {!isCreating && !isEditing && selectedTenant ? (
              <TenantReadOnlyView selectedTenant={selectedTenant} />
            ) : null}

            {!isCreating && !isEditing && !selectedTenant ? (
              <div className="bg-white rounded-2xl p-10 shadow-sm border border-dashed border-gray-200 text-center text-slate-500">
                {selectedPropertyId
                  ? "Select a tenant from the sidebar, or create a new one."
                  : "Select a landlord and property from the sidebar to view tenants."}
              </div>
            ) : null}
          </div>
        </div>
      </main>

      {showDepositDialog && selectedTenant && (
        <LeaseDepositDialog
          leases={activeLeases}
          tenantName={selectedTenant.full_name}
          onClose={() => setShowDepositDialog(false)}
        />
      )}

      {showTerminationModal && activeLease && selectedTenant && (
        <TerminationModal
          tenantId={selectedTenantId}
          leaseId={activeLease.id}
          tenantName={selectedTenant.full_name}
          onClose={() => setShowTerminationModal(false)}
          onSuccess={() => {
            setShowTerminationModal(false);
            setShowArchived(true);
            markSuccess();
          }}
        />
      )}
    </div>
  );
}
