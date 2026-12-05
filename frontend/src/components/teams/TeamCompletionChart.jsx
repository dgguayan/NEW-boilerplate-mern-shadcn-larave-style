import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

export default function TeamCompletionChart({ daily, color }) {
  return <ResponsiveContainer width="100%" height="100%">
    <BarChart data={daily} margin={{ right: 8, bottom: 4, left: 0 }} accessibilityLayer>
      <CartesianGrid vertical={false} stroke="var(--border)" />
      <XAxis dataKey="date" tickFormatter={(date) => date.slice(5)} tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }} minTickGap={28} />
      <YAxis allowDecimals={false} width={34} tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }} />
      <Tooltip contentStyle={{ background: 'var(--popover)', color: 'var(--popover-foreground)', border: '1px solid var(--border)' }} />
      <Bar dataKey="completed" name="Completed tasks" fill={color || '#6366f1'} radius={[3, 3, 0, 0]} />
    </BarChart>
  </ResponsiveContainer>;
}
