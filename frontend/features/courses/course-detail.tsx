'use client';

import { L, Localized } from '@/frontend/components/language-provider';
import { Preview } from '@/frontend/components/preview';
import { Button } from '@/frontend/components/ui/button';
import Link from 'next/link';
import { cn } from '@/shared/utils';
import Image from 'next/image';

/**
 * The top of a student's course page: title, description, picture and Continue (to the part Continue Learning would open).
 * Feedback and ratings are not a feature of the platform yet, so nothing of them is shown: no rating, no empty list, no placeholder line.
 */
const CourseDetailPage = ({ initialCourse: course, continueHref }: { initialCourse: {id:string;title:string;description:string|null;imageUrl?:string|null}; continueHref?: string }) => {
	const description = typeof course.description === 'string' ? course.description : '';
	// Text a teacher typed in the course settings is plain; older courses may hold rich text from the retired editor.
	const rich = /^\s*<[a-z][\s\S]*>/i.test(description);
	return (
		<div data-course-detail className="py-2">
			<div className="grid grid-cols-1 items-start gap-6 sm:grid-cols-2 sm:gap-8">
				<div className="min-w-0">
					<h1 dir="auto" className="text-3xl font-bold text-slate-950 break-words">
						{course.title}
					</h1>

					<div className={cn('mt-2 text-sm', !description && 'text-slate-500 italic')}>
						{!description && <L id="common.no_description"/>}
						{description && (rich ? <div className="-mx-[15px]"><Preview value={description} /></div> : <p dir="auto" className="whitespace-pre-line break-words text-slate-700">{description}</p>)}
					</div>

					{continueHref && (
						<Button asChild className="mt-4 w-full"><Link data-course-continue href={continueHref}><L id="common.continue_studying"/></Link></Button>
					)}
				</div>

				<div className="min-w-0">
					{course.imageUrl && (
						<div className="w-full h-[350px] relative">
							<Localized as={Image} labels={{"alt":"common.course_image"}}
								className="rounded-md shadow-md object-cover "
								src={course.imageUrl}
								fill
							/>
						</div>
					)}
				</div>
			</div>

		</div>
	);
};

export default CourseDetailPage;
