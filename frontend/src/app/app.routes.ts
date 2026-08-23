import type { Route, Routes } from '@angular/router';
import { LayoutComponent } from './shared/components/layout/layout.component';
import type { LegalSlug } from './legal/services/legal-document.service';

/**
 * One legal document under the site shell.
 *
 * The child with the empty path is what puts the page inside `LayoutComponent`; the
 * slug travels as route data and `withComponentInputBinding` delivers it to the
 * component's `document` input, so the three routes are one component three times.
 */
function legalRoute(slug: LegalSlug, breadcrumb: string): Route {
    return {
        component: LayoutComponent,
        path: slug,
        data: { breadcrumb },
        children: [
            {
                path: '',
                loadComponent: () =>
                    import('./legal/components/legal-page/legal-page.component')
                        .then(m => m.LegalPageComponent),
                data: { document: slug }
            }
        ]
    };
}

export const routes: Routes = [
    {
        path: 'work',
        loadChildren: () => import('./desktop/desktop.module').then(m => m.DesktopModule),
        data: { breadcrumb: 'Practice' }
    },
    {
        path: 'desktop',
        loadChildren: () => import('./desktop/desktop.module').then(m => m.DesktopModule),
        data: { breadcrumb: 'Desktop' }
    },
    {
        path: 'workbench',
        loadChildren: () => import('./desktop/desktop.module').then(m => m.DesktopModule),
        data: { breadcrumb: 'Workbench' }
    },
    {
        // The stage-driven practice surface. No LayoutComponent wrapper: the surface
        // is full-viewport and owns its own chrome, the way the legacy /workbench route
        // did. `scoreId` binds straight to the component input via withComponentInputBinding.
        // `/practice/demo` resolves through the same component; ScoreDocumentService
        // recognises the id and serves the bundled demo score from assets.
        path: 'practice/:scoreId',
        loadComponent: () =>
            import('./practice/components/practice-session-view/practice-session-view.component')
                .then(m => m.PracticeSessionViewComponent),
        data: { breadcrumb: 'Practice' }
    },
    {
        component: LayoutComponent,
        path: 'score',
        data: { breadcrumb: 'Score' },
        children: [
            {
                path: ':slug',
                loadComponent: () => import('./library/components/score-info/score-info.component').then(m => m.ScoreInfoComponent),
                resolve: {
                    score: () => import('./library/resolvers/score-info.resolver').then(m => m.scoreInfoResolver)
                }
            }
        ]
    },
    {
        component: LayoutComponent,
        path: 'account',
        loadChildren: () => import('./account/account.module').then(m => m.AccountModule),
        data: { breadcrumb: 'Account' }
    },
    {
        component: LayoutComponent,
        path: 'blog',
        loadChildren: () => import('./blog/blog.module').then(m => m.BlogModule),
        data: { breadcrumb: 'Blog' }

    },
    {
        component: LayoutComponent,
        path: 'import',
        loadChildren: () => import('./import/import.module').then(m => m.ImportModule),
        data: { breadcrumb: 'Import' }
    },
    // The three legal documents. Each is a top-level path of its own, because a link to
    // a privacy policy is `/privacy` — that is where a visitor looks and where a
    // regulator expects to find it — and each is spelled out rather than grouped under
    // a shared parent: a parent with `path: ''` matches the empty path before the home
    // route below ever gets a chance, and the landing page then renders as the shell
    // with an empty outlet.
    legalRoute('legal', 'Legal'),
    legalRoute('privacy', 'Privacy'),
    legalRoute('terms', 'Terms'),
    {
        path: 'library',
        component: LayoutComponent,
        loadChildren: () => import('./library/library.module').then(m => m.LibraryModule),
        data: { breadcrumb: 'Library' }
    },
    {
        component: LayoutComponent,
        path: 'exercises',
        loadChildren: () => import('./exercises/exercises.module').then(m => m.ExercisesModule),
        data: { breadcrumb: 'Exercises' }

    },
    {
        component: LayoutComponent,
        path: '',
        loadChildren: () => import('./home/home.module').then(m => m.HomeModule),
        data: { breadcrumb: 'Home' }
    },
    {
        path: 'error',
        loadComponent: () => import('./shared/components/error/error.component').then(m => m.ErrorComponent),
        data: { breadcrumb: 'Erreur' }
    },
    {
        path: '**',
        redirectTo: ''
    }
];
