import {
  Bell,
  Blocks,
  Cpu,
  ListChecks,
  MonitorSmartphone,
  Server,
  SlidersHorizontal,
  Sparkles,
  type LucideIcon,
} from "lucide-react";

export type NavItem = {
  id: string;
  label: string;
  description: string;
  wf: string;
  icon: LucideIcon;
};

export type NavGroup = {
  id: string;
  label: string;
  items: NavItem[];
};

export const NAV_GROUPS: NavGroup[] = [
  {
    id: "api",
    label: "接口与模型",
    items: [
      {
        id: "configs",
        label: "配置方案",
        description: "API 切换与当前生效状态",
        wf: "WF1",
        icon: SlidersHorizontal,
      },
      {
        id: "providers",
        label: "供应商管理",
        description: "供应商模板与协议",
        wf: "WF1",
        icon: Server,
      },
    ],
  },
  {
    id: "capabilities",
    label: "能力",
    items: [
      {
        id: "skills",
        label: "技能管理",
        description: "跨工具技能聚合与迁移",
        wf: "WF2",
        icon: Sparkles,
      },
      {
        id: "mcp",
        label: "MCP 管理",
        description: "MCP 安装、迁移与快照",
        wf: "WF2",
        icon: Blocks,
      },
      {
        id: "llama",
        label: "本地模型",
        description: "本地推理控制台（llama.cpp / Strata）",
        wf: "WF3",
        icon: Cpu,
      },
    ],
  },
  {
    id: "runtime",
    label: "运行",
    items: [
      {
        id: "tasks",
        label: "任务下发",
        description: "无头任务与执行计划",
        wf: "WF4",
        icon: ListChecks,
      },
      {
        id: "phone",
        label: "通知提醒",
        description: "手机推送与桌面横幅",
        wf: "WF5",
        icon: Bell,
      },
      {
        id: "devices",
        label: "设备互联",
        description: "配对设备与远程操作",
        wf: "WF5",
        icon: MonitorSmartphone,
      },
    ],
  },
];

export type NavIntent = { type: "configs-new" } | { type: "providers-create-return" };

export const ALL_NAV_ITEMS = NAV_GROUPS.flatMap((group) => group.items);

export function findNavItem(id: string): NavItem {
  return ALL_NAV_ITEMS.find((item) => item.id === id) ?? ALL_NAV_ITEMS[0];
}
