import { redirect } from 'next/navigation';

import { ADMIN_ROUTES } from '@/constants/routes';

export default function PartnersRoute() {
  redirect(ADMIN_ROUTES.dashboard);
}
