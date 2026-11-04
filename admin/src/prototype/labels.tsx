import { Badge } from '../ui';
import { roleLabels } from './store';
import type { OrgRole, OrgStatus, ReviewStatus, UserStatus } from './types';

const roleTone: Record<OrgRole, string> = { owner: 'published', manager: 'pending', member: 'archived' };
const reviewTone: Record<ReviewStatus, string> = {
  approved: 'ready',
  pending: 'pending',
  rejected: 'failed',
};
const reviewLabels: Record<ReviewStatus, string> = {
  approved: '已通过',
  pending: '待审核',
  rejected: '已拒绝',
};
const orgTone: Record<OrgStatus, string> = { active: 'ready', suspended: 'pending', dissolved: 'archived' };
const orgLabels: Record<OrgStatus, string> = { active: '正常', suspended: '已停用', dissolved: '已解散' };
const userTone: Record<UserStatus, string> = { active: 'ready', disabled: 'archived' };
const userLabels: Record<UserStatus, string> = { active: '正常', disabled: '已停用' };
const kindTone = { learn: 'ready', train: 'pending', exam: 'failed' } as const;
const kindLabels = { learn: '学习', train: '训练', exam: '考试' } as const;
const contentTone = { draft: 'pending', published: 'ready', archived: 'archived' } as const;
const contentLabels = { draft: '草稿', published: '已发布', archived: '已归档' } as const;

export const RoleBadge = ({ role }: { role: OrgRole }) => (
  <Badge status={roleTone[role]} label={roleLabels[role]} />
);
export const ReviewBadge = ({ status }: { status: ReviewStatus }) => (
  <Badge status={reviewTone[status]} label={reviewLabels[status]} />
);
export const OrgStatusBadge = ({ status }: { status: OrgStatus }) => (
  <Badge status={orgTone[status]} label={orgLabels[status]} />
);
export const UserStatusBadge = ({ status }: { status: UserStatus }) => (
  <Badge status={userTone[status]} label={userLabels[status]} />
);
/** 成员关系状态：在组织中启用或已移出。 */
export const MembershipStatusBadge = ({ status }: { status: 'active' | 'inactive' }) => (
  <Badge
    status={status === 'active' ? 'ready' : 'archived'}
    label={status === 'active' ? '已启用' : '已移出'}
  />
);
export const ContentStatusBadge = ({ status }: { status: 'draft' | 'published' | 'archived' }) => (
  <Badge status={contentTone[status]} label={contentLabels[status]} />
);
/** 知识文件状态：解析完成、解析中或解析失败。 */
export const KnowledgeStatusBadge = ({ status }: { status: 'ready' | 'pending' | 'failed' }) => (
  <Badge
    status={status}
    label={status === 'ready' ? '已解析' : status === 'pending' ? '解析中' : '解析失败'}
  />
);
export const KindBadge = ({ kind }: { kind: 'learn' | 'train' | 'exam' }) => (
  <Badge status={kindTone[kind]} label={kindLabels[kind]} />
);
