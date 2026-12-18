import {
  Check,
  CircleAlert,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  LoaderCircle,
  Plus,
  ShieldCheck,
  Trash2,
  UserRound,
} from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  changeOwnAccessCode,
  createUser,
  deleteUser,
  listUsers,
  setUserAccessCode,
} from "../lib/api";
import type { UserInfo } from "../types";

type AccessCodesPanelProps = {
  accessKey: string;
  user: UserInfo | null;
  isOwner: boolean;
  clientId: string;
  onOwnCodeChanged: (code: string) => void;
};

function SecretCode({
  value,
  small = false,
  testId,
}: {
  value: string;
  small?: boolean;
  testId?: string;
}) {
  const [shown, setShown] = useState(false);

  useEffect(() => {
    setShown(false);
  }, [value]);

  return (
    <span className={`secret-code${small ? " secret-code--small" : ""}`}>
      <code
        className={`code-value${small ? " code-value--small" : ""}`}
        data-testid={testId}
        aria-label={shown ? undefined : "Access code hidden"}
      >
        {shown ? value : "••••••••"}
      </code>
      <button
        type="button"
        className="secret-code__toggle"
        aria-label={shown ? "Hide access code" : "Show access code"}
        aria-pressed={shown}
        title={shown ? "Hide access code" : "Show access code"}
        onClick={() => setShown((current) => !current)}
      >
        {shown ? <EyeOff size={13} /> : <Eye size={13} />}
      </button>
    </span>
  );
}

function CopyCodeButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={`copy-btn${copied ? " is-copied" : ""}`}
      onClick={() => {
        void navigator.clipboard?.writeText(value).then(
          () => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1600);
          },
          () => undefined,
        );
      }}
    >
      {copied ? <Check size={13} /> : <Copy size={13} />}
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

export function AccessCodesPanel({
  accessKey,
  user,
  isOwner,
  clientId,
  onOwnCodeChanged,
}: AccessCodesPanelProps) {
  const [ownCode, setOwnCode] = useState(user?.accessCode ?? "");
  const [newOwnCode, setNewOwnCode] = useState("");
  const [ownBusy, setOwnBusy] = useState(false);
  const [ownError, setOwnError] = useState<string | null>(null);
  const [ownNotice, setOwnNotice] = useState<string | null>(null);

  const [users, setUsers] = useState<UserInfo[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [adminError, setAdminError] = useState<string | null>(null);
  const [adminNotice, setAdminNotice] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftCode, setDraftCode] = useState("");
  const [savingId, setSavingId] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [newUsername, setNewUsername] = useState("");
  const [newCode, setNewCode] = useState("");
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    setOwnCode(user?.accessCode ?? "");
  }, [user?.accessCode]);

  const loadUsers = useCallback(async () => {
    if (!isOwner) return;
    setLoadingUsers(true);
    setAdminError(null);
    try {
      const result = await listUsers(accessKey);
      setUsers(Array.isArray(result.users) ? result.users : []);
    } catch (err) {
      setAdminError(
        err instanceof Error ? err.message : "Could not load access codes.",
      );
    } finally {
      setLoadingUsers(false);
    }
  }, [accessKey, isOwner]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const handleOwnSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (ownBusy) return;
    setOwnBusy(true);
    setOwnError(null);
    setOwnNotice(null);
    try {
      const result = await changeOwnAccessCode(
        accessKey,
        newOwnCode.trim(),
        clientId,
      );
      setOwnCode(result.user.accessCode);
      setNewOwnCode("");
      setOwnNotice("Access code changed. Use the new code from now on.");
      onOwnCodeChanged(result.user.accessCode);
      if (isOwner) void loadUsers();
    } catch (err) {
      setOwnError(
        err instanceof Error ? err.message : "Could not change your access code.",
      );
    } finally {
      setOwnBusy(false);
    }
  };

  const handleCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (creating) return;
    setCreating(true);
    setAdminError(null);
    setAdminNotice(null);
    try {
      const result = await createUser(accessKey, {
        displayName: newName.trim(),
        username: newUsername.trim() || undefined,
        accessCode: newCode.trim() || undefined,
      });
      setAdminNotice(
        `Added ${result.user.displayName}. Their access code is in the list below.`,
      );
      setNewName("");
      setNewUsername("");
      setNewCode("");
      await loadUsers();
    } catch (err) {
      setAdminError(
        err instanceof Error ? err.message : "Could not add that user.",
      );
    } finally {
      setCreating(false);
    }
  };

  const startEdit = (entry: UserInfo) => {
    if (deletingId) return;
    setEditingId(entry.id);
    setConfirmingId(null);
    setDraftCode(entry.accessCode);
    setAdminError(null);
    setAdminNotice(null);
  };

  const startDelete = (entry: UserInfo) => {
    if (deletingId) return;
    setConfirmingId(entry.id);
    setEditingId(null);
    setAdminError(null);
    setAdminNotice(null);
  };

  const saveCode = async (entry: UserInfo) => {
    if (savingId) return;
    setSavingId(entry.id);
    setAdminError(null);
    setAdminNotice(null);
    try {
      const result = await setUserAccessCode(accessKey, entry.id, draftCode.trim());
      setUsers((current) =>
        current.map((item) => (item.id === entry.id ? result.user : item)),
      );
      if (user?.id === entry.id) {
        setOwnCode(result.user.accessCode);
        onOwnCodeChanged(result.user.accessCode);
      }
      setEditingId(null);
      setAdminNotice(
        `Saved a new access code for ${result.user.displayName}. Their old code no longer works.`,
      );
    } catch (err) {
      setAdminError(
        err instanceof Error ? err.message : "Could not save that access code.",
      );
    } finally {
      setSavingId(null);
    }
  };

  const deleteAccess = async (entry: UserInfo) => {
    if (deletingId) return;
    setDeletingId(entry.id);
    setAdminError(null);
    setAdminNotice(null);
    try {
      await deleteUser(accessKey, entry.id);
      setUsers((current) => current.filter((item) => item.id !== entry.id));
      setConfirmingId((current) => (current === entry.id ? null : current));
      if (editingId === entry.id) setEditingId(null);
      setAdminNotice(
        `Deleted access for ${entry.displayName}. Their access code no longer works.`,
      );
    } catch (err) {
      setAdminError(
        err instanceof Error ? err.message : "Could not delete that access.",
      );
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <section className="panel access-panel" aria-labelledby="access-title">
      <div className="panel__head">
        <div>
          <p className="mono-label">Private access</p>
          <h2 id="access-title">Access codes</h2>
        </div>
        <span className="panel__icon">
          <ShieldCheck size={18} />
        </span>
      </div>
      <p className="panel__lede">
        Every person needs their own access code. Only share a code with the
        person who should control your PCs. You can change a code or delete
        access for a person later.
      </p>

      {user ? (
        <div className="own-code">
          <div className="own-code__row">
            <div>
              <span className="code-label">Your access code</span>
              <SecretCode value={ownCode} testId="own-access-code" />
              <span className="code-owner">
                <UserRound size={13} />
                {user.displayName} · @{user.username}
              </span>
            </div>
            <CopyCodeButton value={ownCode} />
          </div>

          <form className="inline-code-form" onSubmit={handleOwnSubmit}>
            <label className="field-label" htmlFor="new-own-code">
              Change your code
            </label>
            <div className="panel-input-row">
              <input
                id="new-own-code"
                className="panel-input"
                value={newOwnCode}
                onChange={(event) => {
                  setNewOwnCode(event.target.value);
                  if (ownError) setOwnError(null);
                  if (ownNotice) setOwnNotice(null);
                }}
                placeholder="New code (1+ characters)"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={64}
              />
              <button
                type="submit"
                className="btn btn--ghost btn--sm"
                disabled={ownBusy || newOwnCode.trim().length < 1}
              >
                {ownBusy ? (
                  <LoaderCircle size={15} className="spin" />
                ) : (
                  <KeyRound size={15} />
                )}
                Save code
              </button>
            </div>
          </form>
          {ownError ? (
            <p className="form-message form-message--error" role="alert">
              <CircleAlert size={15} />
              <span>{ownError}</span>
            </p>
          ) : null}
          {ownNotice ? (
            <p className="form-message form-message--ok" role="status">
              <Check size={15} />
              <span>{ownNotice}</span>
            </p>
          ) : null}
        </div>
      ) : null}

      {isOwner ? (
        <div className="code-admin">
          <div className="code-admin__head">
            <h3>People with access</h3>
            {loadingUsers ? (
              <LoaderCircle size={15} className="spin" />
            ) : (
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={() => void loadUsers()}
              >
                Refresh
              </button>
            )}
          </div>

          {adminError ? (
            <p className="form-message form-message--error" role="alert">
              <CircleAlert size={15} />
              <span>{adminError}</span>
            </p>
          ) : null}
          {adminNotice ? (
            <p className="form-message form-message--ok" role="status">
              <Check size={15} />
              <span>{adminNotice}</span>
            </p>
          ) : null}

          <div className="user-list">
            {users.map((entry) => (
              <div className="user-row" key={entry.id}>
                <div className="user-row__who">
                  <strong>{entry.displayName}</strong>
                  <span>@{entry.username}</span>
                </div>
                {editingId === entry.id ? (
                  <div className="user-row__edit">
                    <input
                      className="panel-input panel-input--code"
                      value={draftCode}
                      onChange={(event) => setDraftCode(event.target.value)}
                      aria-label={`New access code for ${entry.displayName}`}
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      maxLength={64}
                    />
                    <button
                      type="button"
                      className="btn btn--primary btn--sm"
                      disabled={
                        savingId === entry.id || draftCode.trim().length < 1
                      }
                      onClick={() => void saveCode(entry)}
                    >
                      {savingId === entry.id ? (
                        <LoaderCircle size={14} className="spin" />
                      ) : (
                        <Check size={14} />
                      )}
                      Save
                    </button>
                    <button
                      type="button"
                      className="btn btn--ghost btn--sm"
                      onClick={() => setEditingId(null)}
                    >
                      Cancel
                    </button>
                  </div>
                ) : confirmingId === entry.id ? (
                  <div className="user-row__confirm">
                    <span className="user-row__confirm-text">
                      Delete access for {entry.displayName}?
                    </span>
                    <div className="user-row__confirm-actions">
                      <button
                        type="button"
                        className="btn btn--danger btn--sm"
                        disabled={deletingId === entry.id}
                        onClick={() => void deleteAccess(entry)}
                      >
                        {deletingId === entry.id ? (
                          <LoaderCircle size={14} className="spin" />
                        ) : (
                          <Trash2 size={14} />
                        )}
                        {deletingId === entry.id ? "Deleting" : "Delete access"}
                      </button>
                      <button
                        type="button"
                        className="btn btn--ghost btn--sm"
                        disabled={deletingId !== null}
                        onClick={() => setConfirmingId(null)}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="user-row__code">
                    <SecretCode value={entry.accessCode} small />
                    <CopyCodeButton value={entry.accessCode} />
                    <button
                      type="button"
                      className="btn btn--ghost btn--sm"
                      disabled={deletingId !== null}
                      onClick={() => startEdit(entry)}
                    >
                      <KeyRound size={14} />
                      Change
                    </button>
                    {entry.role === "owner" ? null : (
                      <button
                        type="button"
                        className="btn btn--danger btn--sm"
                        disabled={deletingId !== null}
                        onClick={() => startDelete(entry)}
                        aria-label={`Delete access for ${entry.displayName}`}
                      >
                        <Trash2 size={14} />
                        Delete access
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
            {!loadingUsers && users.length === 0 ? (
              <p className="panel-note">No users yet. Add the first person below.</p>
            ) : null}
          </div>

          <form className="create-user-form" onSubmit={handleCreate}>
            <h4>Add a person</h4>
            <div className="create-user-grid">
              <div>
                <label className="field-label" htmlFor="new-user-name">
                  Name
                </label>
                <input
                  id="new-user-name"
                  className="panel-input"
                  value={newName}
                  onChange={(event) => setNewName(event.target.value)}
                  placeholder="Name"
                  maxLength={48}
                />
              </div>
              <div>
                <label className="field-label" htmlFor="new-user-username">
                  Username (optional)
                </label>
                <input
                  id="new-user-username"
                  className="panel-input"
                  value={newUsername}
                  onChange={(event) => setNewUsername(event.target.value)}
                  placeholder="username"
                  autoCapitalize="none"
                />
              </div>
              <div>
                <label className="field-label" htmlFor="new-user-code">
                  Access code (optional)
                </label>
                <input
                  id="new-user-code"
                  className="panel-input"
                  value={newCode}
                  onChange={(event) => setNewCode(event.target.value)}
                  placeholder="Leave empty to generate"
                  maxLength={64}
                  autoCapitalize="none"
                />
              </div>
              <button
                type="submit"
                className="btn btn--primary btn--sm"
                disabled={creating || newName.trim().length < 1}
              >
                {creating ? (
                  <LoaderCircle size={15} className="spin" />
                ) : (
                  <Plus size={15} />
                )}
                Add person
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </section>
  );
}
