// Every route under /admin is an individually allow-listed neutral page; each one authorizes in PostgreSQL through the website context.
const AdminLayout = ({ children }: { children: React.ReactNode }) => <>{children}</>;

export default AdminLayout;
