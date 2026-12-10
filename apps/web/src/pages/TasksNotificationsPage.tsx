import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, CheckCircle2, Plus, Trash2 } from 'lucide-react';
import { api, extractErrorMessage } from '../lib/api';
import { useToast } from '../context/ToastContext';
import {
  Button,
  EmptyState,
  ErrorState,
  Input,
  Modal,
  Select,
  Skeleton,
  Tabs,
} from '../components/ui';

interface TaskRow {
  id: string;
  title: string;
  description: string | null;
  dueDate: string | null;
  status: 'OPEN' | 'IN_PROGRESS' | 'DONE';
  priority: 'LOW' | 'MEDIUM' | 'HIGH';
  isSystemGenerated: boolean;
  document: { id: string; title: string } | null;
}

interface NotificationRow {
  id: string;
  type: string;
  title: string;
  message: string;
  link: string | null;
  isRead: boolean;
  createdAt: string;
}

export function TasksNotificationsPage() {
  const [tab, setTab] = useState<'tasks' | 'notifications'>('tasks');
  const [createOpen, setCreateOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [priority, setPriority] = useState<'LOW' | 'MEDIUM' | 'HIGH'>('MEDIUM');
  const [documentId, setDocumentId] = useState('');
  const queryClient = useQueryClient();
  const { pushToast } = useToast();

  const tasksQuery = useQuery({
    queryKey: ['tasks'],
    queryFn: async () => {
      const res = await api.get('/api/tasks');
      return res.data.tasks as TaskRow[];
    },
  });

  const notifsQuery = useQuery({
    queryKey: ['notifications'],
    queryFn: async () => {
      const res = await api.get('/api/notifications');
      return res.data as { notifications: NotificationRow[]; unreadCount: number };
    },
  });

  const docsQuery = useQuery({
    queryKey: ['owned-documents', 'task-select'],
    queryFn: async () => {
      const res = await api.get('/api/documents/owned');
      return res.data.documents as Array<{ id: string; title: string }>;
    },
  });

  const createTaskMutation = useMutation({
    mutationFn: async () => {
      await api.post('/api/tasks', {
        title: title.trim(),
        description: description.trim() || null,
        dueDate: dueDate ? new Date(dueDate).toISOString() : null,
        priority,
        documentId: documentId || null,
      });
    },
    onSuccess: () => {
      setCreateOpen(false);
      setTitle('');
      setDescription('');
      setDueDate('');
      setDocumentId('');
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      pushToast({ title: 'Task saved to PostgreSQL', variant: 'success' });
    },
    onError: (err) => {
      pushToast({ title: 'Failed to create task', message: extractErrorMessage(err), variant: 'error' });
    },
  });

  const updateTaskStatus = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: 'OPEN' | 'IN_PROGRESS' | 'DONE' }) => {
      await api.patch(`/api/tasks/${id}`, { status });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });

  const deleteTask = useMutation({
    mutationFn: async (id: string) => {
      await api.delete(`/api/tasks/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      pushToast({ title: 'Task deleted', variant: 'info' });
    },
  });

  const markRead = useMutation({
    mutationFn: async (id: string) => {
      await api.patch(`/api/notifications/${id}/read`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });

  const markAllRead = useMutation({
    mutationFn: async () => {
      await api.post('/api/notifications/read-all');
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      pushToast({ title: 'All notifications marked as read', variant: 'success' });
    },
  });

  const tasks = tasksQuery.data || [];
  const notifications = notifsQuery.data?.notifications || [];
  const unreadCount = notifsQuery.data?.unreadCount || 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-ink-900">Tasks & Notifications</h1>
          <p className="text-sm text-ink-500 mt-0.5">
            Persistent security alerts, system reminders, and personal compliance tasks.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {tab === 'tasks' ? (
            <Button variant="primary" onClick={() => setCreateOpen(true)}>
              <Plus className="w-4 h-4" />
              New Task
            </Button>
          ) : (
            unreadCount > 0 && (
              <Button
                variant="secondary"
                loading={markAllRead.isPending}
                onClick={() => markAllRead.mutate()}
              >
                Mark All Read
              </Button>
            )
          )}
        </div>
      </div>

      <Tabs
        active={tab}
        onChange={setTab}
        tabs={[
          { id: 'tasks', label: 'Tasks', count: tasks.filter((t) => t.status !== 'DONE').length },
          { id: 'notifications', label: 'Notifications', count: unreadCount },
        ]}
      />

      {tab === 'tasks' ? (
        tasksQuery.isLoading ? (
          <Skeleton className="h-48" />
        ) : tasksQuery.isError ? (
          <ErrorState
            message={extractErrorMessage(tasksQuery.error)}
            onRetry={() => tasksQuery.refetch()}
          />
        ) : tasks.length === 0 ? (
          <EmptyState
            icon={<CheckCircle2 className="w-6 h-6" />}
            title="No tasks yet"
            description="Create a security review task or link follow-up actions to any confidential document."
            action={
              <Button variant="primary" onClick={() => setCreateOpen(true)}>
                Create First Task
              </Button>
            }
          />
        ) : (
          <div className="space-y-3">
            {tasks.map((task) => (
              <div
                key={task.id}
                className="vault-card p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`font-semibold text-sm ${
                        task.status === 'DONE' ? 'line-through text-ink-500' : 'text-ink-900'
                      }`}
                    >
                      {task.title}
                    </span>
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-accent-400 text-primary-900">
                      {task.priority}
                    </span>
                    {task.isSystemGenerated && (
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-primary-100 text-primary-700">
                        System Alert
                      </span>
                    )}
                  </div>
                  {task.description && <p className="text-xs text-ink-500">{task.description}</p>}
                  <div className="flex flex-wrap items-center gap-3 text-xs text-ink-500">
                    {task.dueDate && <span>Due: {new Date(task.dueDate).toLocaleDateString()}</span>}
                    {task.document && (
                      <Link
                        to={`/documents/${task.document.id}`}
                        className="text-primary-600 font-medium hover:underline"
                      >
                        Linked: {task.document.title}
                      </Link>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <select
                    aria-label={`Status for ${task.title}`}
                    value={task.status}
                    onChange={(e) =>
                      updateTaskStatus.mutate({
                        id: task.id,
                        status: e.target.value as 'OPEN' | 'IN_PROGRESS' | 'DONE',
                      })
                    }
                    className="rounded-[8px] border border-line bg-white px-2.5 py-1.5 text-xs font-medium text-ink-900"
                  >
                    <option value="OPEN">OPEN</option>
                    <option value="IN_PROGRESS">IN PROGRESS</option>
                    <option value="DONE">DONE</option>
                  </select>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Delete task ${task.title}`}
                    className="text-danger hover:bg-red-50"
                    onClick={() => deleteTask.mutate(task.id)}
                  >
                    <Trash2 className="w-4 h-4" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )
      ) : notifsQuery.isLoading ? (
        <Skeleton className="h-48" />
      ) : notifsQuery.isError ? (
        <ErrorState
          message={extractErrorMessage(notifsQuery.error)}
          onRetry={() => notifsQuery.refetch()}
        />
      ) : notifications.length === 0 ? (
        <EmptyState
          icon={<Bell className="w-6 h-6" />}
          title="No notifications"
          description="Share invitations, revocation alerts, and payment updates appear here."
        />
      ) : (
        <div className="space-y-2.5">
          {notifications.map((n) => (
            <div
              key={n.id}
              className={`vault-card p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                !n.isRead ? 'border-l-4 border-l-accent-400 bg-accent-50/40' : ''
              }`}
            >
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-ink-900">{n.title}</span>
                  {!n.isRead && (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-accent-400 text-primary-900">
                      NEW
                    </span>
                  )}
                </div>
                <p className="text-xs text-ink-500">{n.message}</p>
                <p className="text-[11px] text-ink-500">{new Date(n.createdAt).toLocaleString()}</p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {n.link && (
                  <Link to={n.link}>
                    <Button variant="secondary" size="sm">
                      Open
                    </Button>
                  </Link>
                )}
                {!n.isRead && (
                  <Button variant="ghost" size="sm" onClick={() => markRead.mutate(n.id)}>
                    Mark read
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Create Task">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createTaskMutation.mutate();
          }}
          className="space-y-4"
        >
          <Input
            label="Task Title"
            placeholder="Review Q4 audit chain"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
          />
          <div>
            <label htmlFor="task-desc" className="block text-sm font-medium text-ink-900 mb-1.5">
              Description (optional)
            </label>
            <textarea
              id="task-desc"
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full rounded-[8px] border border-line bg-white px-3.5 py-2 text-sm text-ink-900"
              placeholder="Notes or follow-up steps..."
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Select
              label="Priority"
              value={priority}
              onChange={(e) => setPriority(e.target.value as 'LOW' | 'MEDIUM' | 'HIGH')}
            >
              <option value="LOW">LOW</option>
              <option value="MEDIUM">MEDIUM</option>
              <option value="HIGH">HIGH</option>
            </Select>
            <Input
              label="Due Date"
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
            />
          </div>
          <Select
            label="Linked Document (optional)"
            value={documentId}
            onChange={(e) => setDocumentId(e.target.value)}
          >
            <option value="">None</option>
            {(docsQuery.data || []).map((d) => (
              <option key={d.id} value={d.id}>
                {d.title}
              </option>
            ))}
          </Select>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={createTaskMutation.isPending}>
              Save Task
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
