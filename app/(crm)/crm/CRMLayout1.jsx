'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import Link from 'next/link';
import { useSession, signOut } from 'next-auth/react';
import useCurrentUser from '@/utils/useCurrentUser';

import {
   Box,
   Stack,
   Typography,
   Drawer,
   List,
   ListItemButton,
   ListItemIcon,
   ListItemText,
   AppBar,
   Toolbar,
   Badge,
   Tooltip,
   IconButton,
   Menu,
   MenuItem,
   Avatar,
   Switch,
   Fade,
   Divider,
   Dialog,
   DialogContent,
   Chip,
   useMediaQuery,
} from '@mui/material';

import DashboardIcon from '@mui/icons-material/Dashboard';
import PeopleIcon from '@mui/icons-material/People';
import AssignmentIcon from '@mui/icons-material/Assignment';
import BarChartIcon from '@mui/icons-material/BarChart';
import TaskIcon from '@mui/icons-material/Task';
import HomeWorkIcon from '@mui/icons-material/HomeWork';
import MenuOpenIcon from '@mui/icons-material/MenuOpen';
import LightModeIcon from '@mui/icons-material/LightMode';
import DarkModeIcon from '@mui/icons-material/DarkMode';
import LogoutIcon from '@mui/icons-material/Logout';
import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import ArrowBackIosNewRoundedIcon from '@mui/icons-material/ArrowBackIosNewRounded';
import ArrowForwardIosRoundedIcon from '@mui/icons-material/ArrowForwardIosRounded';
import PhotoLibraryRoundedIcon from '@mui/icons-material/PhotoLibraryRounded';
import PersonSearchRoundedIcon from '@mui/icons-material/PersonSearchRounded';
import ManageAccountsRoundedIcon from '@mui/icons-material/ManageAccountsRounded';
import GroupsRoundedIcon from '@mui/icons-material/GroupsRounded';
import BedRoundedIcon from '@mui/icons-material/BedRounded';
import TimelineRoundedIcon from '@mui/icons-material/TimelineRounded';
import AutoGraphRoundedIcon from '@mui/icons-material/AutoGraphRounded';
import CampaignRoundedIcon from '@mui/icons-material/CampaignRounded';
import HeadsetMicRoundedIcon from '@mui/icons-material/HeadsetMicRounded';
import ArrowBackRoundedIcon from '@mui/icons-material/ArrowBackRounded';
import DescriptionRoundedIcon from '@mui/icons-material/DescriptionRounded';
import ArticleRoundedIcon from '@mui/icons-material/ArticleRounded';
import TelegramIcon from '@mui/icons-material/Telegram';
import ExtensionRoundedIcon from '@mui/icons-material/ExtensionRounded';

// для наводок варіанти
import TipsAndUpdatesIcon from '@mui/icons-material/TipsAndUpdates';
import TravelExploreIcon from '@mui/icons-material/TravelExplore';
import RadarIcon from '@mui/icons-material/Radar';

// для воронок варіанти
import FilterAltIcon from '@mui/icons-material/FilterAlt';
import FilterListIcon from '@mui/icons-material/FilterList';

import { useCRMTheme } from './context/CRMThemeContext';

const phoneTypeLabel = {
   personal: 'Особистий',
   work: 'Робочий',
   other: 'Інший',
};

const integrationItems = [
   { label: 'Telegram', path: '/crm/settings/telegram', Icon: TelegramIcon },
];

phoneTypeLabel.personal = 'Основний';
phoneTypeLabel.work = 'Робочий';
phoneTypeLabel.other = 'Інший';

function normalizePhone(phone, idx = 0) {
   if (typeof phone === 'string') {
      return {
         number: phone,
         type: idx === 0 ? 'personal' : 'work',
         note: '',
         showInPortfolio: idx === 0,
         isPrimary: idx === 0,
      };
   }

   return {
      number: phone?.number || phone?.value || '',
      type: phone?.type || 'work',
      note: phone?.note || '',
      showInPortfolio: !!phone?.showInPortfolio,
      isPrimary: !!phone?.isPrimary,
   };
}

function getEmployeeAvatarUrl(user) {
   const primaryPhoto = (user?.photos || []).find((photo) => photo.isPrimary && !photo.isHidden)
      || (user?.photos || []).find((photo) => !photo.isHidden);

   return user?.livePhoto?.url || primaryPhoto?.url || user?.avatarUrl || '';
}

function getEmployeeGalleryPhotos(user) {
   const gallery = [
      ...(user?.livePhoto?.url && !user.livePhoto.isHidden ? [user.livePhoto] : []),
      ...(user?.photos || []).filter((photo) => photo?.url && !photo.isHidden),
   ];

   if (!gallery.length && user?.avatarUrl) {
      gallery.push({ url: user.avatarUrl, caption: user.name || '' });
   }

   return gallery;
}

export default function CRMLayout({ children }) {
   const pathname = usePathname();
   const callCenterMode = pathname?.startsWith('/crm/call-center');
   const navodkyMode = pathname?.startsWith('/crm/navodky4');
   const smallScreen = useMediaQuery('(max-width:599px)');
   const compactNavodky = navodkyMode && smallScreen;

   const [open, setOpen] = useState(false);
   const [anchorEl, setAnchorEl] = useState(null);
   const [generationAnchorEl, setGenerationAnchorEl] = useState(null);
   const [integrationsAnchorEl, setIntegrationsAnchorEl] = useState(null);
   const [focusIntegrationItem, setFocusIntegrationItem] = useState(false);
   const integrationsCloseTimer = useRef(null);
   const integrationsListRef = useRef(null);
   const [profileGalleryOpen, setProfileGalleryOpen] = useState(false);
   const [profileGalleryIndex, setProfileGalleryIndex] = useState(0);

   const { theme, mode, toggleTheme } = useCRMTheme();
   const { data: session } = useSession();
   const traineeMode = session?.user?.role === 'trainee';
   const canOpenAdvertising = !['callcenter', 'trainee'].includes(session?.user?.role);
   const canManageIntegrations = session?.user?.isFallbackAdmin || ['owner', 'admin'].includes(session?.user?.role);

   const { user } = useCurrentUser();
   const userPhones = (user?.phones || [])
      .map(normalizePhone)
      .filter((phone) => phone.number)
      .map((phone) => ({ ...phone, isPrimary: false, showInPortfolio: false, note: '' }));
   const userAvatarUrl = getEmployeeAvatarUrl(user) || session?.user?.avatarUrl || '';
   const userGalleryPhotos = getEmployeeGalleryPhotos(user);
   const activeProfilePhoto = userGalleryPhotos[profileGalleryIndex] || userGalleryPhotos[0] || null;

   const openMenu = Boolean(anchorEl);
   const openGenerationMenu = Boolean(generationAnchorEl);
   const openIntegrationsMenu = Boolean(integrationsAnchorEl);
   const cancelIntegrationsClose = () => clearTimeout(integrationsCloseTimer.current);
   const handleIntegrationsMenuClose = () => {
      cancelIntegrationsClose();
      setIntegrationsAnchorEl(null);
      setFocusIntegrationItem(false);
   };
   const scheduleIntegrationsClose = () => {
      cancelIntegrationsClose();
      integrationsCloseTimer.current = setTimeout(handleIntegrationsMenuClose, 180);
   };
   useEffect(() => () => clearTimeout(integrationsCloseTimer.current), []);
   useEffect(() => {
      if (integrationsAnchorEl && focusIntegrationItem) {
         integrationsListRef.current?.querySelector('[role="menuitem"]')?.focus();
      }
   }, [integrationsAnchorEl, focusIntegrationItem]);

   const handleMenuOpen = (e) => setAnchorEl(e.currentTarget);
   const handleMenuClose = () => {
      setAnchorEl(null);
      setGenerationAnchorEl(null);
      handleIntegrationsMenuClose();
   };
   const handleGenerationMenuOpen = (e) => {
      handleIntegrationsMenuClose();
      setGenerationAnchorEl(e.currentTarget);
   };
   const handleGenerationMenuClose = () => setGenerationAnchorEl(null);
   const handleIntegrationsMenuOpen = (e, keyboard = false) => {
      cancelIntegrationsClose();
      setGenerationAnchorEl(null);
      setFocusIntegrationItem(keyboard);
      setIntegrationsAnchorEl(e.currentTarget);
   };
   const returnToIntegrations = () => {
      integrationsAnchorEl?.focus();
      handleIntegrationsMenuClose();
   };

   const handleLogout = async () => {
      handleMenuClose();
      await signOut({ callbackUrl: '/' });
   };

   // ✅ Пункт "Об'єкти" додано
   const menuItems = [
      { label: 'Операційка', path: '/crm/operations', icon: <TimelineRoundedIcon /> },
      { label: 'Активність', path: '/crm/activity', icon: <AutoGraphRoundedIcon /> },
      // { label: 'Дашборд', path: '/crm', icon: <DashboardIcon /> },
      { label: 'Парсинг', path: '/crm/parsing', icon: <TravelExploreIcon /> },
      { label: 'База', path: '/crm/base', icon: <AssignmentIcon /> },
      { label: "Об'єкти", path: '/crm/objects3', icon: <HomeWorkIcon /> },
      // { label: 'Клієнти', path: '/crm/clients', icon: <PeopleIcon />, badge: 3 },
      { label: 'Воронки', path: '/crm/pipeline', icon: <FilterListIcon />, badge: 5 },
      { label: 'Ліди', path: '/crm/leads3', icon: <PersonSearchRoundedIcon />, badge: 15 },
      // { label: 'Угоди', path: '/crm/deals', icon: <AssignmentIcon /> },
      { label: 'Оренда', path: '/crm/rent', icon: <BedRoundedIcon /> },
      // { label: 'Завдання', path: '/crm/tasks', icon: <TaskIcon />, badge: 2 },
      { label: 'Наводки', path: '/crm/navodky4', icon: <RadarIcon /> },
      { label: 'Персонал', path: '/crm/employees', icon: <GroupsRoundedIcon /> },
      // { label: 'Аналітика', path: '/crm/analytics', icon: <BarChartIcon /> },
   ];

   // Фолбеки (якщо в темі чогось не буде)
   const BG_DARK = theme?.bgDark || '#0f0f17';
   const BG_PANEL = theme?.bgPanel || '#151521';
   const BORDER = theme?.border || '#26263a';
   const TEXT = theme?.text || '#e6e6f0';
   const ACCENT = theme?.accent || '#8b5cf6';
   const HOVER = theme?.hover || 'rgba(139,92,246,0.12)';

   const TEXT_SOFT = theme?.textSoft || 'rgba(230,230,240,0.68)';
   const GLOW = theme?.glow || 'rgba(139,92,246,0.45)';
   const MAIN_GRADIENT =
      theme?.mainGradient ||
      'linear-gradient(180deg, rgba(21,21,33,0.92), rgba(21,21,33,0.78))';

   const isLuxury = mode === 'luxury';
   const isLight = mode === 'light';

   // ✅ Active визначення (і для /crm/clients/123 теж активний)
   const isActive = (path) => {
      if (path === '/crm') return pathname === '/crm';
      return pathname === path || pathname?.startsWith(path + '/');
   };

   return (
      <Box
         sx={{
            display: 'flex',
            minHeight: '100vh',
            color: TEXT,
            background: `
          radial-gradient(circle at 18% 18%, ${ACCENT}20, transparent 45%),
          radial-gradient(circle at 82% 75%, ${ACCENT}12, transparent 42%),
          ${BG_DARK}
        `,
            transition: 'all 0.25s ease',
         }}
      >
         {/* Drawer */}
         {!callCenterMode && <Drawer
            variant={compactNavodky ? 'temporary' : 'permanent'}
            open={open}
            onClose={() => setOpen(false)}
            onMouseEnter={() => { if (!compactNavodky) setOpen(true); }}
            onMouseLeave={() => { if (!compactNavodky) setOpen(false); }}
            sx={{
               // Reserve only the icon rail; the fixed paper expands over the content.
               width: compactNavodky ? 0 : 76,
               flexShrink: 0,
               '& .MuiDrawer-paper': {
                  width: compactNavodky || open ? 240 : 76,
                  transition: 'width 0.35s ease',
                  boxSizing: 'border-box',
                  background: `linear-gradient(180deg, ${BG_DARK}, ${BG_PANEL})`,
                  borderRight: `1px solid ${BORDER}`,
                  color: TEXT_SOFT,
                  overflowX: 'hidden',
                  overflowY: 'auto',
                  scrollbarWidth: 'none',
                  msOverflowStyle: 'none',
                  '&::-webkit-scrollbar': {
                     display: 'none',
                  },
               },
            }}
         >
            <Toolbar
               sx={{
                  justifyContent: 'center',
                  height: 64,        // ✅ фіксована висота
                  minHeight: 64,     // ✅ щоб MUI не міняв
                  py: 0,
                  px: 1.5,
               }}
            >
               <Typography
                  variant="h6"
                  sx={{
                     fontWeight: 900,
                     letterSpacing: 0.2,
                     color: ACCENT,
                     textShadow: `0 0 14px ${GLOW}`,
                     userSelect: 'none',

                     // ✅ ключове:
                     whiteSpace: 'nowrap',
                     overflow: 'hidden',
                     textOverflow: 'ellipsis',

                     // ✅ щоб не було “скачка” від зміни fontSize:
                     fontSize: '0.7rem',
                     width: '100%',
                     textAlign: 'center',
                  }}
               >
                  {open ? 'CRM Karamax' : 'CRM'}
               </Typography>
            </Toolbar>

            <Divider sx={{ borderColor: BORDER, opacity: 0.6 }} />

            <List sx={{ pt: 1 }}>
               {menuItems.map((item) => {
                  const active = isActive(item.path);

                  return (
                     <Tooltip key={item.path} title={!open ? item.label : ''} placement="right">
                        <ListItemButton
                           component={Link}
                           href={item.path}
                           sx={{
                              mx: 1,
                              my: 0.6,
                              px: 2,
                              py: 1.05,
                              borderRadius: 2,
                              border: `1px solid ${active ? ACCENT + '40' : 'transparent'}`,
                              position: 'relative',
                              overflow: 'hidden',
                              // backgroundColor: active ? 'rgba(139,92,246,0.10)' : 'transparent',
                              backgroundColor: active ? HOVER : 'transparent',
                              boxShadow: active
                                 ? `0 0 0 1px ${ACCENT}22, 0 12px 28px ${isLight ? 'rgba(124,58,237,0.10)' : 'rgba(0,0,0,0.35)'}`
                                 : 'none',
                              // ліва смужка як у Linear
                              '&::before': {
                                 content: '""',
                                 position: 'absolute',
                                 left: 0,
                                 top: 10,
                                 bottom: 10,
                                 width: 3,
                                 borderRadius: 10,
                                 background: active
                                    ? `linear-gradient(180deg, ${ACCENT}, ${ACCENT}30)`
                                    : 'transparent',
                                 boxShadow: active ? `0 0 14px ${GLOW}` : 'none',
                                 opacity: active ? 1 : 0,
                                 transition: 'opacity 0.2s ease',
                              },

                              '&:hover': {
                                 backgroundColor: HOVER,
                                 borderColor: `${ACCENT}33`,
                                 boxShadow: `0 0 0 1px ${ACCENT}22, 0 10px 25px ${isLight ? 'rgba(124,58,237,0.10)' : 'rgba(0,0,0,0.30)'}`,
                              },

                              '&:hover::before': {
                                 opacity: 1,
                                 background: `linear-gradient(180deg, ${ACCENT}, rgba(139,92,246,0.15))`,
                                 boxShadow: `0 0 14px ${ACCENT}55`,
                              },
                           }}
                        >
                           <ListItemIcon sx={{ color: ACCENT, minWidth: 40 }}>
                              {item.badge ? (
                                 <Badge
                                    badgeContent={item.badge}
                                    sx={{
                                       '& .MuiBadge-badge': {
                                          backgroundColor: ACCENT,
                                          color: '#fff',
                                          boxShadow: `0 0 14px ${ACCENT}55`,
                                       },
                                    }}
                                 >
                                    {item.icon}
                                 </Badge>
                              ) : (
                                 item.icon
                              )}
                           </ListItemIcon>

                           <Fade in={open}>
                              <ListItemText
                                 primary={item.label}
                                 primaryTypographyProps={{
                                    sx: {
                                       fontWeight: active ? 800 : 650,
                                       color: TEXT,
                                       fontSize: 14,
                                    },
                                 }}
                              />
                           </Fade>
                        </ListItemButton>
                     </Tooltip>
                  );
               })}
            </List>

            <Box sx={{ flexGrow: 1 }} />

            <Box sx={{ px: 2, pb: 2, opacity: open ? 1 : 0, transition: 'opacity 0.2s ease' }}>
               <Typography sx={{ fontSize: 12, color: 'rgba(230,230,240,0.6)' }}>
                  Karamax • внутрішня панель
               </Typography>
            </Box>
         </Drawer>}

         {/* Content */}
         <Box sx={{ flexGrow: 1, minWidth: 0 }}>
            {/* Верхня панель */}
            <AppBar
               position="sticky"
               elevation={0}
               sx={{
                  // background: `linear-gradient(90deg, rgba(21,21,33,0.85), rgba(15,15,23,0.65))`,
                  // background: BG_PANEL,
                  background: isLight
                     ? 'linear-gradient(90deg, rgba(255,255,255,0.88), rgba(246,244,251,0.76))'
                     : isLuxury
                        ? 'linear-gradient(90deg, rgba(23,18,15,0.92), rgba(14,11,9,0.78))'
                        : 'linear-gradient(90deg, rgba(21,21,33,0.85), rgba(15,15,23,0.65))',
                  backdropFilter: 'blur(12px)',
                  borderBottom: `1px solid ${BORDER}`,
                  color: TEXT,
               }}
            >
               <Toolbar sx={{ gap: navodkyMode ? { xs: 1, sm: 2 } : 2, ...(navodkyMode ? { px: { xs: 1.5, sm: 3 } } : {}) }}>
                  <Stack direction="row" alignItems="center" spacing={navodkyMode ? { xs: 1, sm: 2 } : 2} sx={{ flexGrow: 1, minWidth: 0 }}>
                     {callCenterMode ? (!traineeMode && <IconButton component={Link} href="/crm/parsing" aria-label="До CRM" sx={{ color: TEXT }}><ArrowBackRoundedIcon /></IconButton>) : <IconButton
                        color="inherit"
                        onClick={() => setOpen((o) => !o)}
                        aria-label={open ? 'Згорнути меню CRM' : 'Відкрити меню CRM'}
                        aria-expanded={open}
                        sx={{
                           borderRadius: 2,
                           border: `1px solid rgba(255,255,255,0.06)`,
                           background: 'rgba(255,255,255,0.03)',
                           '&:hover': { background: 'rgba(139,92,246,0.10)' },
                        }}
                     >
                        <MenuOpenIcon />
                     </IconButton>}

                     <Box>
                        <Typography sx={{ fontWeight: 900, lineHeight: 1.1, ...(navodkyMode ? { fontSize: { xs: 14, sm: 16 } } : {}) }}>
                           {callCenterMode ? 'Кабінет продзвону' : 'Панель управління'}
                        </Typography>
                        <Typography sx={{ fontSize: 12, color: TEXT_SOFT, ...(navodkyMode ? { display: { xs: 'none', sm: 'block' } } : {}) }}>
                           CRM агентства нерухомості
                        </Typography>
                     </Box>
                  </Stack>

                  {/* Перемикач теми */}
                  {/* <Stack direction="row" alignItems="center" spacing={1} sx={{ mr: 0.5 }}>
                     <DarkModeIcon fontSize="small" />
                     <Switch
                        checked={mode === 'light'}
                        onChange={toggleTheme}
                        sx={{
                           '& .MuiSwitch-thumb': { backgroundColor: ACCENT },
                           '& .MuiSwitch-track': { backgroundColor: 'rgba(139,92,246,0.25)' },
                        }}
                     />
                     <LightModeIcon fontSize="small" />
                  </Stack> */}
                  <IconButton
                     onClick={toggleTheme}
                     aria-label="Змінити тему CRM"
                     sx={{
                        borderRadius: 2,
                        border: `1px solid ${BORDER}`,
                        background: HOVER,
                        px: 1.5
                     }}
                  >
                     {mode === 'dark' && <DarkModeIcon />}
                     {mode === 'light' && <LightModeIcon />}
                     {mode === 'luxury' && <Typography sx={{ fontSize: 14 }}>💎</Typography>}
                  </IconButton>


                  {/* User */}
                  <IconButton onClick={handleMenuOpen} aria-label="Меню профілю" aria-haspopup="menu" aria-controls={openMenu ? 'crm-profile-menu' : undefined} aria-expanded={openMenu ? true : undefined} sx={{ p: 0.4 }}>
                     <Avatar
                        src={userAvatarUrl}
                        sx={{
                           bgcolor: ACCENT,
                           color: '#0b0b12',
                           fontWeight: 900,
                           boxShadow: `0 0 14px ${GLOW}`,
                        }}
                     >
                        {session?.user?.name?.[0]?.toUpperCase() || 'Ю'}
                     </Avatar>
                  </IconButton>

                  <Menu
                     id="crm-profile-menu"
                     anchorEl={anchorEl}
                     open={openMenu}
                     onClose={handleMenuClose}
                     disableScrollLock
                     disableEnforceFocus={openIntegrationsMenu}
                     PaperProps={{
                        sx: {
                           bgcolor: BG_PANEL,
                           color: TEXT,
                           border: `1px solid ${BORDER}`,
                           mt: 1.5,
                           borderRadius: 3,
                           boxShadow: '0 20px 45px rgba(0,0,0,0.55)',
                           minWidth: 300,
                        },
                     }}
                  >
                      <Box sx={{ px: 2, py: 1.2 }}>
                        {/* {session?.user?.name || 'Користувач'} */}
                        <Stack spacing={0}>
                           <Typography sx={{ color: ACCENT, fontWeight: 600 }}>
                              {user?.name || 'Користувач'}
                           </Typography>

                           <Box
                              onClick={(e) => {
                                 e.stopPropagation();
                                 if (userGalleryPhotos.length) {
                                    setProfileGalleryIndex(0);
                                    setProfileGalleryOpen(true);
                                    handleMenuClose();
                                 }
                              }}
                              sx={{
                                 width: '100%',
                                 height: 150,
                                 my: 1,
                                 borderRadius: 2,
                                 overflow: 'hidden',
                                 border: `1px solid ${BORDER}`,
                                 bgcolor: 'rgba(255,255,255,0.04)',
                                 cursor: userGalleryPhotos.length ? 'pointer' : 'default',
                                 display: 'flex',
                                 alignItems: 'center',
                                 justifyContent: 'center',
                              }}
                           >
                              {userAvatarUrl ? (
                                 <Box component="img" src={userAvatarUrl} alt={user?.name || ''} sx={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                              ) : (
                                 <PhotoLibraryRoundedIcon sx={{ color: 'rgba(255,255,255,0.55)', fontSize: 42 }} />
                              )}
                           </Box>

                           <Typography sx={{ color: 'rgba(255,255,255,0.6)', fontSize: 12 }}>
                              {user?.position || '—'} · {user?.role || ''}
                           </Typography>
                           <Stack spacing={0.35} sx={{ mt: 0.75 }}>
                              {userPhones.length ? userPhones.map((phone, idx) => (
                                 <Typography
                                    key={`${phone.number}-${idx}`}
                                    sx={{ color: 'rgba(255,255,255,0.68)', fontSize: 12, lineHeight: 1.2 }}
                                 >
                                    {phoneTypeLabel[phone.type] || 'Інший'}: {phone.number}
                                 </Typography>
                              )) : (
                                 <Typography sx={{ color: 'rgba(255,255,255,0.45)', fontSize: 12 }}>
                                    Телефони не вказані
                                 </Typography>
                              )}
                           </Stack>
                           {user?.isFallbackAdmin && (
                              <Chip label="ENV" size="small" color="warning" />
                           )}
                        </Stack>
                      </Box>

                     {canOpenAdvertising && (
                        <MenuItem component={Link} href="/crm/advertising" onClick={handleMenuClose}>
                           <CampaignRoundedIcon sx={{ mr: 1, color: '#fb923c' }} /> Рекламний кабінет
                        </MenuItem>
                     )}

                     {['owner', 'admin', 'manager', 'callcenter', 'realtor', 'trainee'].includes(session?.user?.role) && <MenuItem component={Link} href="/crm/call-center" onClick={handleMenuClose}>
                        <HeadsetMicRoundedIcon sx={{ mr: 1, color: '#60a5fa' }} /> Кабінет продзвону
                     </MenuItem>}

                     {!traineeMode && <MenuItem
                        onMouseEnter={handleGenerationMenuOpen}
                        onClick={handleGenerationMenuOpen}
                        sx={{ justifyContent: 'space-between', gap: 2 }}
                     >
                        <Box sx={{ display: 'flex', alignItems: 'center' }}>
                           <DescriptionRoundedIcon sx={{ mr: 1, color: ACCENT }} /> Генерації
                        </Box>
                        <ArrowForwardIosRoundedIcon sx={{ fontSize: 14, color: 'rgba(255,255,255,0.55)' }} />
                     </MenuItem>}

                      <Menu
                         anchorEl={generationAnchorEl}
                         open={openGenerationMenu}
                         onClose={handleGenerationMenuClose}
                         disableScrollLock
                         anchorOrigin={{ vertical: 'top', horizontal: 'right' }}
                        transformOrigin={{ vertical: 'top', horizontal: 'left' }}
                        MenuListProps={{
                           onMouseLeave: handleGenerationMenuClose,
                        }}
                        PaperProps={{
                           sx: {
                              bgcolor: BG_PANEL,
                              color: TEXT,
                              border: `1px solid ${BORDER}`,
                              ml: 0.75,
                              borderRadius: 3,
                              boxShadow: '0 20px 45px rgba(0,0,0,0.55)',
                              minWidth: 220,
                           },
                        }}
                     >
                        <MenuItem component={Link} href="/crm/gen" onClick={handleMenuClose}>
                           <ArticleRoundedIcon sx={{ mr: 1, color: ACCENT }} /> Договори продажу
                        </MenuItem>
                        <MenuItem component={Link} href="/crm/gen-rent" onClick={handleMenuClose}>
                           <BedRoundedIcon sx={{ mr: 1, color: ACCENT }} /> Договори оренди
                        </MenuItem>
                     </Menu>

                     {!traineeMode && <MenuItem component={Link} href="/crm/roles" onClick={handleMenuClose}>
                        <ManageAccountsRoundedIcon sx={{ mr: 1, color: ACCENT }} /> Логіка ролей
                     </MenuItem>}

                     {canManageIntegrations && <MenuItem
                        id="crm-integrations-trigger"
                        aria-haspopup="menu"
                        aria-controls={openIntegrationsMenu ? 'crm-integrations-menu' : undefined}
                        aria-expanded={openIntegrationsMenu}
                        onPointerEnter={event => { if (event.pointerType === 'mouse') handleIntegrationsMenuOpen(event); }}
                        onPointerLeave={event => { if (event.pointerType === 'mouse') scheduleIntegrationsClose(); }}
                        onClick={event => handleIntegrationsMenuOpen(event, event.detail === 0)}
                        onKeyDown={event => {
                           if (event.key === 'ArrowRight') {
                              event.preventDefault();
                              event.stopPropagation();
                              handleIntegrationsMenuOpen(event, true);
                           }
                        }}
                        sx={{ justifyContent: 'space-between', gap: 2, bgcolor: openIntegrationsMenu ? HOVER : undefined }}
                     >
                        <Box sx={{ display: 'flex', alignItems: 'center' }}>
                           <ExtensionRoundedIcon sx={{ mr: 1, color: ACCENT }} /> Інтеграції
                        </Box>
                        <ArrowForwardIosRoundedIcon sx={{ fontSize: 14, color: TEXT_SOFT }} />
                     </MenuItem>}

                     <MenuItem onClick={handleLogout}>
                        <LogoutIcon sx={{ mr: 1, color: ACCENT }} /> Вийти
                     </MenuItem>
                  </Menu>
                  <Menu
                     id="crm-integrations-menu"
                     anchorEl={integrationsAnchorEl}
                     open={openMenu && canManageIntegrations && openIntegrationsMenu}
                     onClose={(_, reason) => reason === 'tabKeyDown' ? handleMenuClose() : returnToIntegrations()}
                     disableScrollLock
                     hideBackdrop
                     disableAutoFocus={!focusIntegrationItem}
                     autoFocus={focusIntegrationItem}
                     disableEnforceFocus
                     disableRestoreFocus
                     anchorOrigin={{ vertical: smallScreen ? 'bottom' : 'top', horizontal: smallScreen ? 'right' : 'left' }}
                     transformOrigin={{ vertical: 'top', horizontal: 'right' }}
                     sx={{ pointerEvents: 'none' }}
                     MenuListProps={{
                        ref: integrationsListRef,
                        'aria-labelledby': 'crm-integrations-trigger',
                        onKeyDown: event => {
                           if (event.key === 'ArrowLeft') {
                              event.preventDefault();
                              event.stopPropagation();
                              returnToIntegrations();
                           }
                        },
                     }}
                     PaperProps={{
                        onPointerEnter: event => { if (event.pointerType === 'mouse') cancelIntegrationsClose(); },
                        onPointerLeave: event => { if (event.pointerType === 'mouse') scheduleIntegrationsClose(); },
                        sx: {
                           pointerEvents: 'auto',
                           bgcolor: BG_PANEL,
                           color: TEXT,
                           border: `1px solid ${BORDER}`,
                           borderRadius: 3,
                           boxShadow: '0 20px 45px rgba(0,0,0,0.4)',
                           minWidth: 220,
                           maxWidth: 'calc(100vw - 32px)',
                        },
                     }}
                  >
                     {integrationItems.map(({ label, path, Icon }) => <MenuItem key={path} component={Link} href={path} selected={isActive(path)} onClick={handleMenuClose} sx={{ '&:hover, &.Mui-selected': { bgcolor: HOVER } }}>
                        <Icon sx={{ mr: 1, color: ACCENT }} /> {label}
                     </MenuItem>)}
                  </Menu>
               </Toolbar>
            </AppBar>

            {/* Main */}
            <Box
               component="main"
               sx={{
                  p: callCenterMode ? { xs: 1.25, md: 2 } : navodkyMode ? { xs: 0, sm: 1, md: 1.5 } : 3,
                  m: callCenterMode ? { xs: 1, md: 1.5 } : navodkyMode ? { xs: 0.75, md: 2 } : 2,
                  borderRadius: 3,
                  // background: `linear-gradient(180deg, rgba(21,21,33,0.92), rgba(21,21,33,0.78))`,
                  background: MAIN_GRADIENT,
                  border: `1px solid ${BORDER}`,
                  boxShadow: isLight
                     ? '0 18px 40px rgba(124,58,237,0.08)'
                     : isLuxury
                        ? '0 22px 50px rgba(0,0,0,0.45), 0 0 0 1px rgba(212,175,55,0.06)'
                        : '0 18px 45px rgba(0,0,0,0.45)',
                  minHeight: 'calc(100vh - 88px)',
               }}
            >
               {children}
            </Box>
         </Box>

          <Dialog
             fullScreen
             open={profileGalleryOpen}
             onClose={() => setProfileGalleryOpen(false)}
             disableScrollLock
             PaperProps={{
               sx: {
                  bgcolor: '#05050a',
                  color: '#fff',
               },
            }}
         >
            <DialogContent
               sx={{
                  p: 0,
                  minHeight: '100vh',
                  position: 'relative',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  overflow: 'hidden',
               }}
            >
               <IconButton
                  onClick={() => setProfileGalleryOpen(false)}
                  sx={{
                     position: 'absolute',
                     top: 16,
                     right: 16,
                     zIndex: 3,
                     color: '#fff',
                     bgcolor: 'rgba(255,255,255,0.1)',
                     '&:hover': { bgcolor: 'rgba(255,255,255,0.18)' },
                  }}
               >
                  <CloseRoundedIcon />
               </IconButton>

               {userGalleryPhotos.length > 1 && (
                  <>
                     <IconButton
                        onClick={() => setProfileGalleryIndex((idx) => (idx - 1 + userGalleryPhotos.length) % userGalleryPhotos.length)}
                        sx={{
                           position: 'absolute',
                           left: { xs: 10, md: 24 },
                           top: '50%',
                           transform: 'translateY(-50%)',
                           zIndex: 3,
                           color: '#fff',
                           bgcolor: 'rgba(255,255,255,0.1)',
                           '&:hover': { bgcolor: 'rgba(255,255,255,0.18)' },
                        }}
                     >
                        <ArrowBackIosNewRoundedIcon />
                     </IconButton>

                     <IconButton
                        onClick={() => setProfileGalleryIndex((idx) => (idx + 1) % userGalleryPhotos.length)}
                        sx={{
                           position: 'absolute',
                           right: { xs: 10, md: 24 },
                           top: '50%',
                           transform: 'translateY(-50%)',
                           zIndex: 3,
                           color: '#fff',
                           bgcolor: 'rgba(255,255,255,0.1)',
                           '&:hover': { bgcolor: 'rgba(255,255,255,0.18)' },
                        }}
                     >
                        <ArrowForwardIosRoundedIcon />
                     </IconButton>
                  </>
               )}

               {activeProfilePhoto?.url ? (
                  <Box
                     component="img"
                     src={activeProfilePhoto.url}
                     alt={activeProfilePhoto.caption || user?.name || ''}
                     sx={{
                        width: '100%',
                        height: '100%',
                        maxWidth: '100vw',
                        maxHeight: '100vh',
                        objectFit: 'contain',
                     }}
                  />
               ) : (
                  <Stack alignItems="center" spacing={1}>
                     <PhotoLibraryRoundedIcon sx={{ fontSize: 64, color: 'rgba(255,255,255,0.55)' }} />
                     <Typography sx={{ color: 'rgba(255,255,255,0.72)', fontWeight: 700 }}>
                        Фото поки немає
                     </Typography>
                  </Stack>
               )}

               <Stack
                  alignItems="center"
                  spacing={0.4}
                  sx={{
                     position: 'absolute',
                     left: 16,
                     right: 16,
                     bottom: 18,
                     zIndex: 2,
                     textAlign: 'center',
                     pointerEvents: 'none',
                     textShadow: '0 2px 12px rgba(0,0,0,0.75)',
                  }}
               >
                  <Typography sx={{ color: '#fff', fontWeight: 900 }}>
                     {user?.name || session?.user?.name || ''}
                  </Typography>
                  {!!activeProfilePhoto?.caption && (
                     <Typography sx={{ color: 'rgba(255,255,255,0.72)', fontSize: 13 }}>
                        {activeProfilePhoto.caption}
                     </Typography>
                  )}
                  {userGalleryPhotos.length > 1 && (
                     <Typography sx={{ color: 'rgba(255,255,255,0.62)', fontSize: 12 }}>
                        {profileGalleryIndex + 1} / {userGalleryPhotos.length}
                     </Typography>
                  )}
               </Stack>
            </DialogContent>
         </Dialog>
      </Box>
   );
}
